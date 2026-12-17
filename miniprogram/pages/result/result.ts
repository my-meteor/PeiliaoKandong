import { inferForm } from '../../utils/food-form';
import { chooseImage, ImagePickError } from '../../utils/image-source';
import { inspectQuality } from '../../utils/photo-quality';
import { editReading } from '../../utils/nutrition-edit';
import { barcodeRoute, productRecord, saveProduct, removeProduct,submitProduct } from '../../utils/barcode';
import type { BarcodeInfo } from '../../utils/barcode';
import { initialPortion, intakeFor } from '../../utils/intake';
import { nutrientTable } from '../../utils/nutrient-filter';
import { parseNutritionTable } from '../../shared/engine/index';
import { isNrvHeader } from '../../shared/engine/nutrition-schema';
import { copyRecentScans, previewRecentCrops, captureHint, readRetake } from '../../utils/photo-analysis';
import {
  analyzeTextSafe,
  buildResultView,
  setCurrentAnalysis,
  getValidCurrentAnalysis,
  isCurrentAnalysisStale,
} from '../../utils/local-analysis';
import type { ResultView } from '../../utils/local-analysis';
import type { NutritionRecognitionStep } from '../../utils/photo-analysis';

function formatMs(value?: number): string {
  return typeof value === 'number' && value >= 0 ? `${value}ms` : '-';
}

function formatAiTrace(trace?: NutritionRecognitionStep['aiTrace']): string {
  if (!trace) return '';
  const usage = trace.usage
    ? `；tokens 入${trace.usage.input}/出${trace.usage.output}`
    : '';
  const ingredients = trace.ingredients
    ? `；配料未在OCR找到${trace.ingredients.missing}/${trace.ingredients.total}`
    : '';
  return `AI：提交${trace.submit.ok ? '成功' : '失败'}(${trace.submit.code || '-'}) ${formatMs(
    trace.submit.elapsedMs,
  )}；轮询${trace.polls}次 ${formatMs(trace.pollElapsedMs)}；校验${
    trace.validation
  }；回退${trace.fallbackReason || '无'}；总${formatMs(trace.totalMs)}${usage}${ingredients}`;
}

function formatTimings(timings?: NutritionRecognitionStep['timings']): string {
  if (!timings) return '';
  const bytes = timings.uploadBytes
    ? ` ${Math.round(timings.uploadBytes / 1024)}KB`
    : '';
  return `阶段耗时：准备${formatMs(timings.prepareMs)} 创建${formatMs(
    timings.createMs,
  )} 上传${formatMs(timings.uploadMs)} 登记${formatMs(
    timings.registerMs,
  )} AI${formatMs(timings.aiMs)} 文字${formatMs(timings.textMs)} 表格${formatMs(
    timings.tableMs,
  )} 清理${formatMs(timings.cleanupMs)} 总${formatMs(
    timings.totalMs,
  )}；图片${timings.imageWidth || '?'}×${timings.imageHeight || '?'}${bytes}`;
}
import { NUTRITION_ASSESSMENT_SOURCE } from '../../shared/engine/index';
import type { FoodForm } from '../../shared/engine/index';
const FOOD_FORMS: FoodForm[]=['unknown','solid','liquid'];

function packSummary(view:ResultView,weight?:string){
  return intakeFor(view.nutrition,initialPortion(view.nutrition,weight)).summary;
}

Page({
  copyRecentScans,
  previewRecentCrops,
  data: {
    retaking:false,
    barcode:null as BarcodeInfo|null,
    productName:'',
    productText:'',
    packSummary:'',
    editor:null as null|{index:number;name:string;amount:string;percent:string;original:string;reason:string;error:string;showPercent:boolean;changed:boolean},
    captureHint:'',
    view: null as ResultView | null,
    invalidated: false,
    hasRecognitionRecord: false,
    showRecognitionRecord: false,
    recognitionRecord: '',
    formManual:false,
    foodFormIndex:0,
    foodFormLabels:['未确认','固体','液体'],
    standardIndex:0,
    standardLabels:['GB 28050—2011','GB 28050—2025（暂未接入）'],
    assessmentTaskId:'',
    showAssessmentDetails:false,
    scoreOpen:false,
  },

  onShow() {
    this.setData({editor:null});
    const analysis = getValidCurrentAnalysis();
    if (!analysis) {
      this.setData({
        view: null,
        invalidated: isCurrentAnalysisStale(),
        hasRecognitionRecord:false,showRecognitionRecord:false,recognitionRecord:'',
        foodFormIndex:0,standardIndex:0,assessmentTaskId:'',showAssessmentDetails:false,
      });
      return;
    }

    const sameTask=this.data.assessmentTaskId===analysis.taskId;
    const basis=analysis.nutrition?.basis || parseNutritionTable(analysis.text).basis;
    const inferred=FOOD_FORMS.indexOf(inferForm(basis,analysis.product).form);
    const foodFormIndex=sameTask && this.data.formManual?this.data.foodFormIndex:inferred;
    const standardIndex=sameTask?this.data.standardIndex:0;
    const view=buildResultView(analysis,{foodForm:FOOD_FORMS[foodFormIndex],
      standard:standardIndex===1?'GB28050-2025':'GB28050-2011'});
    this.setData({
      view,packSummary:packSummary(view,analysis.product?.netWeight),
      barcode:analysis.barcode||null,productName:sameTask && this.data.barcode?.code===analysis.barcode?.code
        ?this.data.productName:analysis.product?.productName||'',productText:analysis.barcode?analysis.text:'',
      formManual:sameTask && this.data.formManual,foodFormIndex,standardIndex,assessmentTaskId:analysis.taskId,
      scoreOpen:sameTask && this.data.scoreOpen,
      invalidated: false,
      captureHint:captureHint(analysis.nutrition,analysis.recognitionSteps || []),
      hasRecognitionRecord:Boolean(analysis.recognitionSteps?.length),
      showRecognitionRecord:false,recognitionRecord:'',
    });
    wx.setNavigationBarTitle({ title: '解读结果' });
  },

  changeName(e:WechatMiniprogram.Input){this.setData({productName:e.detail.value});},
  saveBarcode(){
    const current=getValidCurrentAnalysis();
    if(!current?.barcode || current.taskId!==this.data.assessmentTaskId || this.data.retaking)return;
    try{
      const record=productRecord(current,this.data.productName);
      const lines=record.nutrition.rows.map(r=>r.name+' '+r.displayValue+' '+(r.displayNrv||'')).join('\n');
      wx.showModal({title:'核对商品信息',content:[record.product.productName,record.code,record.text,
        record.allergenStatement,record.nutrition.basis,lines,'仅保存在本机，同一条码的旧记录将被替换。'].filter(Boolean).join('\n'),
        confirmText:'确认保存',cancelText:'取消',success:r=>{
          if(!r.confirm || current!==getValidCurrentAnalysis())return;
          try{
            const saved=saveProduct(record);
            setCurrentAnalysis({...current,product:saved.product,barcode:{code:saved.code,version:saved.version,date:saved.date,source:'device'}});
            this.onShow();
            wx.showToast({title:'已保存到本机'});
          }catch{wx.showToast({title:'本机保存失败',icon:'none'});}
        }});
    }catch(e){wx.showModal({title:'暂未保存',content:(e as Error).message,showCancel:false});}
  },
  shareBarcode(){
    const info=this.data.barcode;
    if(info?.source!=='device')return;
    wx.showModal({title:'提交共享库审核',content:'将上传本机已保存的条码、商品信息、配料文字、致敏提示和营养表。审核通过后其他用户可以查询，不上传照片。',confirmText:'同意提交',cancelText:'取消',
      success:async r=>{
        if(!r.confirm || this.data.barcode?.code!==info.code)return;
        const ok=await submitProduct(info.code).catch(()=>false);
        wx.showToast({title:ok?'已提交审核':'未提交，已保留本机记录',icon:'none'});
      }});
  },
  deleteBarcode(){
    const current=getValidCurrentAnalysis();
    if(current?.barcode?.source!=='device')return;
    const code=current.barcode.code;
    wx.showModal({title:'删除本机商品记录',content:code,confirmText:'删除',success:r=>{
      if(!r.confirm || current!==getValidCurrentAnalysis())return;
      try{removeProduct(code);setCurrentAnalysis({...current,barcode:undefined});this.onShow();}
      catch{wx.showToast({title:'删除失败',icon:'none'});}
    }});
  },
  refreshBarcode(){
    if(this.data.barcode)wx.redirectTo({url:barcodeRoute('/pages/camera/camera',this.data.barcode.code)});
  },
  editRow(event:WechatMiniprogram.TouchEvent){
    const current=getValidCurrentAnalysis();
    const index=Number(event.currentTarget.dataset.index);
    const table=this.data.view?.nutrition;
    const row=table?.rows[index];
    if(!current || current.taskId!==this.data.assessmentTaskId || this.data.retaking || !table || !row) return;
    const original=current.originalNutrition?.rows[index] || row;
    this.setData({editor:{index,name:row.name,amount:row.value==null?'':row.displayValue,
      percent:row.nrv==null?'':String(row.nrv),original:original.displayValue+'  '+(original.displayNrv||''),
      reason:row.checkReason||'',error:'',changed:!!row.userConfirmed,
      showPercent:!table.columnLabels?.length || table.columnLabels.some(isNrvHeader)}});
  },
  closeEdit(){this.setData({editor:null});},
  changeReading(event:WechatMiniprogram.Input){
    const editor=this.data.editor;
    const key=event.currentTarget.dataset.field;
    if(editor && (key==='amount'||key==='percent')) this.setData({editor:{...editor,[key]:event.detail.value,error:''}});
  },
  saveReading(){this.applyReading(false);},
  restoreReading(){this.applyReading(true);},
  applyReading(restore:boolean){
    const current=getValidCurrentAnalysis();
    const editor=this.data.editor;
    if(!current || !editor || this.data.retaking || current.taskId!==this.data.assessmentTaskId) return;
    const table=nutrientTable(current.nutrition || parseNutritionTable(current.text));
    const original=current.originalNutrition || table;
    const {index,name,amount,percent}=editor;
    if(table.rows[index]?.name!==name || original.rows[index]?.name!==name) return;
    try {
      const nutrition=restore?{...table,needsReview:original.needsReview,rows:table.rows.map((r,i)=>i===index?original.rows[i]:r)}
        :editReading(table,index,amount,percent);
      setCurrentAnalysis({...current,nutrition,originalNutrition:original});
      this.onShow();
      wx.showToast({title:restore?'已恢复原值':'已更新解读',icon:'none'});
    } catch(e){
      this.setData({editor:{...editor,error:(e as Error)?.message || '请检查输入'}});
    }
  },
  async onRetakeNutrition() {
    const current = getValidCurrentAnalysis();
    if (!current || this.data.retaking) return;
    this.setData({retaking:true});
    try {
      const image = await chooseImage('camera');
      if (current !== getValidCurrentAnalysis()) return;
      const quality=await inspectQuality(image);
      if (current !== getValidCurrentAnalysis()) return;
      if(quality.level==='bad'){
        wx.showModal({title:'请重新补拍',content:quality.message,showCancel:false});
        return;
      }
      const confirmed=await new Promise<boolean>(resolve=>wx.showModal({
        title:'确认补拍的营养表',content:quality.message+'。请确认拍的是同一款食品，表头和数值清晰完整。确认后上传识别。',
        confirmText:'确认识别',cancelText:'取消',success:r=>resolve(r.confirm),fail:()=>resolve(false),
      }));
      if(!confirmed || current!==getValidCurrentAnalysis()) return;
      const result = await readRetake(image,current.nutrition);
      if (current !== getValidCurrentAnalysis()) return;
      let replacement=result.table;
      if(result.changes && result.candidate){
        const accept=await new Promise<boolean>(resolve=>wx.showModal({
          title:'请核对两次识别差异',content:result.candidate!.basis+'（原值 → 补拍值）\n'+result.changes+
            '\n请对照同一包装，确认后使用整张补拍表。',
          confirmText:'使用补拍',cancelText:'保留原表',success:r=>resolve(r.confirm),fail:()=>resolve(false),
        }));
        if(!accept || current!==getValidCurrentAnalysis()) return;
        replacement=result.candidate;
      }
      if (replacement && result.step) {
        const steps = (current.recognitionSteps || []).filter(step=>step.stage !== '单独补拍');
        setCurrentAnalysis({...current,originalNutrition:undefined,retakeHint:undefined,nutrition:replacement,recognitionSteps:[...steps,result.step]});
        this.onShow();
        wx.showToast({title:'已更新营养表'});
      } else {
        wx.showModal({title:'已保留原结果',content:result.message,showCancel:false});
      }
    } catch (error) {
      if (error instanceof ImagePickError && error.code === 'CANCELLED') return;
      wx.showToast({title:error instanceof ImagePickError ? error.message : '补拍失败，已保留原结果',icon:'none'});
    } finally {
      this.setData({retaking:false});
    }
  },

  onConfirmIngredient(event: WechatMiniprogram.TouchEvent) {
    const current = getValidCurrentAnalysis();
    const {index, choice} = event.currentTarget.dataset;
    const check = this.data.view?.ingredientChecks[Number(index)];
    if (!current || !check || current.taskId !== this.data.assessmentTaskId || this.data.retaking) return;
    const {name, alternative, start} = check;
    if (!current.text.startsWith(name, start)) return;
    const selected = choice === 'ocr' ? alternative : name;
    let next = current;
    if (selected !== name) {
      const text = current.text.slice(0,start) + selected + current.text.slice(start + name.length);
      const result = analyzeTextSafe(text);
      if (!result.ok) return wx.showToast({title:result.message, icon:'none'});
      next = {...current, ...result.analysis};
    }
    setCurrentAnalysis({...next, confirmedIngredients:[...(current.confirmedIngredients || []), selected]});
    this.setData({assessmentTaskId:next.taskId});
    this.onShow();
  },

  toggleScore() {
    this.setData({scoreOpen:!this.data.scoreOpen});
  },

  onDetail(event: WechatMiniprogram.TouchEvent) {
    const nodeId = String(event.currentTarget.dataset.nodeId || '');
    const analysis = getValidCurrentAnalysis();
    if (!analysis || !analysis.match.matches.some((item) => item.nodeId === nodeId &&
      (item.entry || this.data.view?.aiDrafts.some(d=>d.nodeId===nodeId)))) return;
    wx.navigateTo({ url: `/pages/detail/detail?nodeId=${encodeURIComponent(nodeId)}` });
  },

  onRetake() {
    wx.redirectTo({ url: '/pages/camera/camera' });
  },

  onFoodFormChange(event: WechatMiniprogram.PickerChange) {
    const index=Number(event.detail.value);
    const analysis=getValidCurrentAnalysis();
    if(!analysis||!Number.isInteger(index)||!FOOD_FORMS[index])return;
    const view=buildResultView(analysis,{foodForm:FOOD_FORMS[index],
      standard:this.data.standardIndex===1?'GB28050-2025':'GB28050-2011'});
    this.setData({formManual:true,foodFormIndex:index,view,packSummary:packSummary(view,analysis.product?.netWeight)});
  },

  onStandardChange(event: WechatMiniprogram.PickerChange) {
    const index=Number(event.detail.value);
    const analysis=getValidCurrentAnalysis();
    if(!analysis||![0,1].includes(index))return;
    const view=buildResultView(analysis,{foodForm:FOOD_FORMS[this.data.foodFormIndex],
      standard:index===1?'GB28050-2025':'GB28050-2011'});
    this.setData({standardIndex:index,view,packSummary:packSummary(view,analysis.product?.netWeight)});
  },

  onRowAssessment(event:WechatMiniprogram.TouchEvent) {
    const row=this.data.view?.nutritionDisplayRows[Number(event.currentTarget.dataset.index)];
    if (!row || !getValidCurrentAnalysis()) return;
    wx.showModal({title:row.name+' · '+row.label,content:row.explanation,showCancel:false,confirmText:'知道了'});
  },

  onAssessmentDetails() {
    if(!getValidCurrentAnalysis())return;
    this.setData({showAssessmentDetails:!this.data.showAssessmentDetails});
  },

  onCopyNutritionSource() {
    if(!getValidCurrentAnalysis())return;
    const source=NUTRITION_ASSESSMENT_SOURCE;
    wx.setClipboardData({data:`GB 28050—2011 ${source.title}\n${source.sections}\n${source.url}\n\n${source.calculationSource}\n${source.calculationUrl}`});
  },

  onRecognitionRecord() {
    const analysis=getValidCurrentAnalysis();
    if(!analysis?.recognitionSteps?.length)return;
    const record=analysis.recognitionSteps.map(step=>[
      `${step.stage}：${step.width||'?'}×${step.height||'?'}像素`,
      `表格接口：${step.tableStatus}；采用：${step.selectedSource||'无'}`,
      formatAiTrace(step.aiTrace),
      formatTimings(step.timings),
      step.evidenceText ? `独立OCR对照原文：\n${step.evidenceText}` : '',
      step.textError || '', step.diagnosis || '', step.parsed || '',
      `文字识别原文：\n${step.text}`,
      `表格单元格（行/列/置信度/文字）：\n${step.cells.map(cell=>
        `${cell.row}/${cell.col}/${cell.confidence??'未知'}/${cell.text}`).join('\n')}`,
    ].filter(Boolean).join('\n')).join('\n\n');
    this.setData({showRecognitionRecord:!this.data.showRecognitionRecord,recognitionRecord:record});
  },

  onCopyRecognitionRecord() {
    if(!getValidCurrentAnalysis()||!this.data.recognitionRecord)return;
    wx.setClipboardData({data:this.data.recognitionRecord});
  },

  goVerify() {
    wx.redirectTo({ url: '/pages/verify/verify' });
  },

  goHome() {
    wx.reLaunch({ url: '/pages/index/index' });
  },
});
