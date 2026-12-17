import { IS_LOCAL_MODE } from '../../config/env';
import { requestCloudDetail } from '../../utils/cloud-analysis';
import {
  buildDetailMessage,
  buildDetailView,
  buildResultView,
  getValidCurrentAnalysis,
} from '../../utils/local-analysis';
import type { DetailView } from '../../utils/local-analysis';

Page({
  data: {
    view: null as DetailView | null,
    nodeId: '',
    sourcesOpen: false,
    aiNote:'',
  },

  onLoad(query: Record<string, string | undefined>) {
    this.setData({ nodeId: query.nodeId ? query.nodeId : '' });
  },

  onShow() {
    this.refresh();
  },

  async refresh() {
    const nodeId = this.data.nodeId;
    if (!nodeId) {
      this.setData({view:buildDetailMessage('未找到这项配料。')});
      return;
    }

    // 先用当前分析快照渲染，云端详情返回后再覆盖。
    const analysis = getValidCurrentAnalysis();
    const result=analysis && buildResultView(analysis);
    const draft=result?.aiDrafts.find(d=>d.nodeId===nodeId);
    const aiNote=draft?.text || result?.items.find(i=>i.nodeId===nodeId)?.productUse || '';
    this.setData({ view: buildDetailView(nodeId),aiNote });
    if (IS_LOCAL_MODE || draft) return;
    if (!analysis || !analysis.taskId || analysis.taskId.startsWith('local-')) return;

    const outcome = await requestCloudDetail(analysis.taskId, nodeId);
    if (this.data.nodeId !== nodeId) return;
    if (getValidCurrentAnalysis()?.taskId !== analysis.taskId) {
      this.setData({ view: buildDetailView(nodeId),aiNote:'' });
      return;
    }

    // 请求期间文字已修改，旧任务不再展示。
    if (!getValidCurrentAnalysis()) {
      this.setData({ view: buildDetailView(nodeId) });
      return;
    }

    if (outcome.ok) {
      this.setData({ view: outcome.detail });
      return;
    }

    // 网络类失败保留本地快照；归属、过期等错误必须清空旧内容。
    if (!outcome.canUseLocal) {
      this.setData({ view: buildDetailMessage(outcome.message),aiNote:'' });
    }
  },

  toggleSources() {
    this.setData({sourcesOpen: !this.data.sourcesOpen});
  },

  onCopyLink(event: WechatMiniprogram.TouchEvent) {
    const url = event.currentTarget.dataset.url;
    if (!url) return;
    wx.setClipboardData({ data: String(url) });
  },
});
