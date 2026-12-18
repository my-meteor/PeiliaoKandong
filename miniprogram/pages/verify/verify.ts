import { returnToComparison } from '../../utils/compare';
import { IS_LOCAL_MODE } from '../../config/env';
import { supplementIngredients } from '../../utils/hybrid-analysis';
import {
  MAX_TEXT_LENGTH,
  analyzeTextSafe,
  buildVerifyPreview,
  createRequestId,
  setCurrentAnalysis,
  setDraftText,
} from '../../utils/local-analysis';
import {
  takePendingImage,
  type PickedImage,
} from '../../utils/image-source';
import {
  isLowConfidence,
  requestLabelOcr,
} from '../../utils/ocr';
import type {
  VerifyPreviewView,
} from '../../utils/local-analysis';
import { readIngredients } from '../../utils/ingredient-recognition';

const SAMPLE_TEXT =
  '配料：小麦粉、白砂糖、植物油、全脂乳粉、可可粉、食用盐、食品添加剂（碳酸氢钠、柠檬酸）、食用香精。致敏物质提示：含有小麦、乳制品。净含量：100克\n' +
  '营养成分表 每100克 NRV%\n能量1600千焦 19%\n蛋白质12.0克 20%\n脂肪2.0克 3%\n碳水化合物77.8克 26%\n糖3.2克\n钠100毫克 5%';

const DRAFT_STORAGE_KEY = 'peiliaokandong:draft-text';

const INITIAL_PREVIEW = buildVerifyPreview('');

function canStartFor(text: string, preview: VerifyPreviewView): boolean {
  return (
    text.trim() !== '' &&
    text.length <= MAX_TEXT_LENGTH &&
    !preview.failed
  );
}

Page({
  photoNotice:"",
  photoLabel:undefined as import('../../utils/ocr').FoodLabel|undefined,
  data: {
    pair:'',
    text: '',
    textLength: 0,
    isSample: false,
    maxLength: MAX_TEXT_LENGTH,
    preview: INITIAL_PREVIEW as VerifyPreviewView,
    canStart: false,
    submitting: false,
    errorMessage: '',
    canUseLocal: false,
    requestId: '',
    image: null as PickedImage | null,
    productInfo: '',
    ocrMessage: '',
    ocrLowConfidence: false,
    recognizing: false,
    ocrDone: false,
    ocrStatusText: '',
  },

  onLoad(query: Record<string, string | undefined>) {
    this.setData({pair:query.pair||''});
    const pendingImage = takePendingImage();
    const draft = wx.getStorageSync(DRAFT_STORAGE_KEY);
    const draftText = typeof draft === 'string' ? draft : '';

    if (query.sample === '1') {
      this.setData({ image: null });
      this.updateText(SAMPLE_TEXT, true);
      return;
    }

    if (pendingImage) {
      const localMessage =
        draftText.trim() !== ''
          ? 'OCR 未配置：已恢复上次草稿，请核对是否与当前图片一致；如不一致请清空后手动输入。'
          : 'OCR 未配置：已保留原图，请先手动输入或核对文字。';

      this.setData({
        image: pendingImage,
        ocrMessage: IS_LOCAL_MODE ? localMessage : '',
        ocrLowConfidence: false,
        ocrDone: false,
        ocrStatusText: '',
      });
    }

    this.updateText(draftText, false);

    if (pendingImage && !IS_LOCAL_MODE && draftText.trim() === '') {
      this.runRecognition(pendingImage);
    }
  },

  onShow() {
    if (!this.data.submitting) return;
    this.setData({
      submitting: false,
      canStart: canStartFor(this.data.text, this.data.preview),
    });
  },

  updateText(text: string, isSample: boolean) {
    const preview = buildVerifyPreview(text);
    const textLength = text.length;
    const overLimit = textLength > MAX_TEXT_LENGTH;

    setDraftText(text);

    if (!isSample) {
      if (text === '') {
        wx.removeStorageSync(DRAFT_STORAGE_KEY);
      } else {
        wx.setStorageSync(DRAFT_STORAGE_KEY, text);
      }
    }

    this.photoNotice="";
    this.photoLabel=undefined;
    this.setData({
      text,
      textLength,
      isSample,
      preview,
      requestId: '',
      submitting: false,
      canStart: canStartFor(text, preview),
      errorMessage: overLimit
        ? `文字超过 ${MAX_TEXT_LENGTH} 字，请分段核对。`
        : '',
      canUseLocal: false,
    });
  },

  onInput(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.updateText(event.detail.value, false);
  },

  onPasteFromClipboard() {
    wx.getClipboardData({
      success: (res) => {
        const value = (res.data || '').trim();
        if (value === '') {
          wx.showToast({ title: '剪贴板没有文字', icon: 'none' });
          return;
        }
        this.updateText(value, false);
      },
      fail: () => {
        wx.showToast({ title: '无法读取剪贴板', icon: 'none' });
      },
    });
  },

  onClear() {
    this.setData({ productInfo: '' });
    this.updateText('', false);
  },

  onPreviewImage() {
    if (!this.data.image) return;
    wx.previewImage({ urls: [this.data.image.path] });
  },

  onRecognize() {
    const image = this.data.image;
    if (!image) return;
    this.runRecognition(image);
  },

  async runRecognition(image: PickedImage) {
    if (this.data.recognizing) return;

    if (IS_LOCAL_MODE) {
      this.setData({
        ocrMessage: 'OCR 未配置：已保留原图，请先手动输入或核对文字。',
        ocrLowConfidence: false,
        ocrStatusText: '',
      });
      return;
    }

    this.setData({
      recognizing: true,
      productInfo: '',
      ocrMessage: '',
      ocrLowConfidence: false,
      ocrStatusText: '正在上传原图…',
    });
    const result = await requestLabelOcr(image, {
      useAI:true,
      onProgress: (percent) => {
        this.setData({
          ocrStatusText:
            percent >= 100 ? '图片已上传，正在识别文字…' : `上传中 ${percent}%`,
        });
      },
    });

    if (!result.ok) {
      this.setData({
        recognizing: false,
        ocrMessage: result.message,
        ocrLowConfidence: false,
        ocrStatusText: '',
      });
      return;
    }

    const extracted = await readIngredients(image,result);
    const filteredText = extracted.text || result.text;
    const filtered = filteredText !== result.text;

    this.updateText(filteredText, false);
    this.photoNotice=extracted.statement;
    this.photoLabel=result.aiLabel;
    this.setData({
      recognizing: false,
      productInfo: extracted.productInfo,
      ocrMessage: extracted.found
        ? '已自动截取配料部分，请核对是否完整。'
        : filtered
          ? '未找到“配料”标题，已尽量提取配料行，请核对。'
          : '已识别文字，请逐字核对原图。',
      ocrLowConfidence: isLowConfidence(result),
      ocrDone: true,
      ocrStatusText: '',
    });
  },

  onRetake() {
    wx.navigateBack({
      fail: () => {
        wx.redirectTo({ url: '/pages/index/index' });
      },
    });
  },

  onStart() {
    this.runAnalysis(false);
  },

  onUseLocal() {
    this.runAnalysis(true);
  },

  async runAnalysis(forceLocal: boolean) {
    if (this.data.submitting) return;

    const text = this.data.text;
    if (text.trim() === '') {
      this.setData({
        errorMessage: '请先粘贴或输入配料文字。',
        canUseLocal: false,
      });
      return;
    }

    const requestId = this.data.requestId
      ? this.data.requestId
      : createRequestId();

    this.setData({
      requestId,
      submitting: true,
      canStart: false,
      errorMessage: '',
      canUseLocal: false,
    });

    const outcome=analyzeTextSafe(text,{requestId});
    if(outcome.ok && !forceLocal) {
      const label=this.photoLabel;
      if(this.photoNotice) outcome.analysis.allergenStatement=this.photoNotice;
      outcome.analysis=await supplementIngredients(label ? {...outcome.analysis,
        aiIngredients:label.ingredients,allergenStatement:this.photoNotice || label.allergensRaw,
        product:{productName:label.productName,category:label.category,brand:label.brand,netWeight:label.netWeight}
      } : outcome.analysis);
    }

    // 请求期间用户已修改或清空文字，丢弃这次已经过期的结果。
    if (
      this.data.requestId !== requestId ||
      this.data.text.trim() !== text.trim()
    ) {
      this.setData({
        submitting: false,
        canStart: canStartFor(this.data.text, this.data.preview),
      });
      return;
    }

    if (!outcome.ok) {
      const preview = this.data.preview;
      this.setData({
        submitting: false,
        canStart: canStartFor(text, preview),
        errorMessage: outcome.message,
        canUseLocal: outcome.canUseLocal,
      });
      return;
    }

    setCurrentAnalysis(outcome.analysis);
    if(returnToComparison(this.data.pair,outcome.analysis,()=>{
      this.setData({submitting:false,canStart:true,errorMessage:'未能返回对比页，请重试。'});
    }))return;
    wx.navigateTo({
      url: '/pages/result/result',
      fail: () => {
        this.setData({
          submitting: false,
          canStart: canStartFor(text, this.data.preview),
          errorMessage: '无法打开结果页，请重试。',
          canUseLocal: false,
        });
      },
    });
  },
});
