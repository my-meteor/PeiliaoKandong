# 云端配置与验收

## 1. 准备独立环境

使用自己的微信小程序 AppID 替换 `project.config.json` 的游客值。在 `miniprogram/config/env.ts` 中填写自己的云环境 ID。根目录的 `.env.example` 是变量说明，不会自动上传或读取。密钥仅配置在对应云函数的环境变量中。提交代码前恢复示例配置。

## 2. 数据与函数

1. 执行 `npm run build:shared` 和 `npm run build:library`。
2. 按 [集合与索引](../database/cloud/collections.json) 建立集合、权限和索引。上传记录、分析任务和共享商品库禁止客户端直接读写。导入前确认当前环境，使用空集合试运行。
3. 将生成的 `database/import/cloud/ingredients.json` 和 `sources.json` 分别导入同名集合。文件为逐行 JSON。共享商品按 [审核说明](../database/cloud/product-catalog.md) 管理。
4. 依次上传以下函数并在云端安装各自依赖。不要单独上传生成的 shared 目录。

| 功能 | 云函数 |
| --- | --- |
| 上传登记、结束处理、定时清理 | createImageUpload、finishImageUpload、cleanupImageUploads |
| 配料匹配、详情 | explainIngredients、getIngredientDetail |
| 文字与表格识别 | recognizeLabel、recognizeNutritionTable |
| 千问工作流 | recognizeFoodByAI |
| 商品库 | productCatalog |

核实 cleanupImageUploads 的定时触发器已按 config.json 启用。云存储需允许用户在自己的上传路径写入，禁止公开读取。实际云调用和模型调用可能产生费用。

## 3. 识别服务

- 两个 OCR 函数使用 `TENCENT_OCR_SECRET_ID`、`TENCENT_OCR_SECRET_KEY` 和 `TENCENT_OCR_REGION`。使用具备对应识别权限的凭据。
- recognizeFoodByAI 使用 `DASHSCOPE_API_KEY`、`QWEN_APP_ID`、`QWEN_BASE_URL`。使用北京业务空间的兼容地址，格式见 [变量模板](../.env.example)。
- 在百炼创建支持图片输入与后台任务的工作流。开始节点接收用户文本和图片列表，视觉模型绑定内置 query 与 imageList，结束节点输出模型 result。仅返回 JSON，字段和提示词见 [food.js](../cloudfunctions/recognizeFoodByAI/food.js) 的 schema 与 prompt。空白单元格保留空字符串，不补造缺失值。使用已发布的应用 ID。
- 提交图片后客户端轮询后台结果。照片可能通过临时链接传给识别服务，发布前须核对用户告知、授权、服务权限、存储清理和调用预算。

## 4. 验收

使用不含个人信息的测试包装。确认拍照后取消不会上传，双图确认能得到同一包装的结果，失败后能重试；核对小数点、单位、糖的空百分比和过敏原提示。检查临时文件清理、未审核商品不可见以及关闭云配置后本地手动输入仍可使用。
