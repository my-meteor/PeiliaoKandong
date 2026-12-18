import { findNutritionRegion } from '../shared/engine/index';
import { NUTRITION_MAX_LONG_SIDE } from './image-source';
import type { PickedImage } from './image-source';
import type { OcrSuccess } from './ocr';

/** 用原始临时照片裁剪，不放大已经压缩过的小字。失败时由调用方保留第一次结果。 */
export async function cropNutritionImage(image: PickedImage, ocr: OcrSuccess): Promise<PickedImage | null> {
  // 分别尝试两路坐标，避免把重复框混在一起。
  const region = findNutritionRegion(ocr.lines, ocr.imageWidth || 0, ocr.imageHeight || 0) ||
    findNutritionRegion((ocr.tables || []).flatMap(table=>table.cells), ocr.imageWidth || 0, ocr.imageHeight || 0);
  return region ? renderCrop(image,ocr,region) : null;
}

export async function renderCrop(image:PickedImage,ocr:OcrSuccess,region:{x:number;y:number;width:number;height:number}) {
  const original = await new Promise<WechatMiniprogram.GetImageInfoSuccessCallbackResult>((resolve, reject) =>
    wx.getImageInfo({ src: image.path, success: resolve, fail: reject }));
  const canvas = await new Promise<WechatMiniprogram.Canvas | null>((resolve) => {
    wx.createSelectorQuery().select('#nutrition-crop-canvas').fields({ node: true }).exec((result) =>
      resolve(result[0] && result[0].node || null));
  });
  if (!canvas) return null;
  const scaleX = original.width / ocr.imageWidth!;
  const scaleY = original.height / ocr.imageHeight!;
  const sx = Math.floor(region.x * scaleX), sy = Math.floor(region.y * scaleY);
  const sw = Math.min(original.width - sx, Math.ceil(region.width * scaleX));
  const sh = Math.min(original.height - sy, Math.ceil(region.height * scaleY));
  const scale = Math.min(1, NUTRITION_MAX_LONG_SIDE / Math.max(sw, sh));
  canvas.width = Math.max(1, Math.round(sw * scale));
  canvas.height = Math.max(1, Math.round(sh * scale));
  try {
    const bitmap = canvas.createImage();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('IMAGE_LOAD_TIMEOUT')), 5000);
      bitmap.onload = () => { clearTimeout(timer); resolve(); };
      bitmap.onerror = () => { clearTimeout(timer); reject(new Error('IMAGE_LOAD_FAILED')); };
      bitmap.src = original.path;
    });
    canvas.getContext('2d').drawImage(bitmap, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    const path = await new Promise<string>((resolve, reject) => wx.canvasToTempFilePath({
      canvas, width: canvas.width, height: canvas.height,
      destWidth: canvas.width, destHeight: canvas.height,
      fileType: 'jpg', quality: 0.95,
      success: (result) => resolve(result.tempFilePath), fail: reject,
    }));
    const info = wx.getFileSystemManager().statSync(path);
    if (!info || Array.isArray(info) || !info.size || info.size > 5 * 1024 * 1024) return null;
    return { path, size: info.size, source: image.source, width: canvas.width, height: canvas.height };
  } finally {
    canvas.width = 1;
    canvas.height = 1;
  }
}
