# 配料看懂 · PeiliaoKandong

一款用 TypeScript 开发的微信小程序。拍摄食品包装或粘贴配料表，查看配料的通俗解释、常见用途、营养含量和可能的过敏原。

## 界面预览

<p align="center">
  <a href="docs/screenshots/home.jpg"><img src="docs/screenshots/home.jpg" height="560" alt="配料看懂首页，提供拍照识别、条码扫描、相册选择和手动输入"></a>
  &nbsp;&nbsp;
  <a href="docs/screenshots/result.jpg"><img src="docs/screenshots/result.jpg" height="560" alt="香蕉干解读结果，展示综合评分、营养分级、配料用途和食品对比入口"></a>
</p>

<p align="center">早期界面截图 · 当前首页已隐藏扫码入口，支持两款食品对比</p>

## 先在本地试用

使用 Node.js 24 和 npm，在项目根目录运行以下命令。

```sh
npm ci
npm run build:shared
npm run preview -- "配料：水、白砂糖、全脂乳粉、食用盐"
```

在微信开发者工具中导入包含 `project.config.json` 的根目录。默认使用游客 AppID 和空云环境 ID。如工具不支持游客模式，请使用自己的测试 AppID。在首页点「手动输入」，粘贴上面的配料，例如可查看全脂乳粉相关的乳类提示。

本地模式可运行文本解析、解释库匹配、示例和测试。**照片识别和共享商品库需要自行部署云服务**，步骤见 [云端配置](docs/cloud.md)。代码包不含线上账号、用户记录、已发布的百炼工作流或预填充商品库。

## 功能

- 拍照或相册选图，检测清晰度，支持同一包装的两张照片合并、预览确认及失败重试。
- 解析复合配料，区分解释库内容与 AI 补充说明，标出可能的过敏配料。
- 展示营养成分表、可编辑的识别值、分级依据、综合评分和按包装规格换算的摄入量。
- 首页暂时隐藏扫码入口，保留本机条码记录和共享商品库查询功能。

## 开发

| 路径 | 用途 |
| --- | --- |
| `miniprogram/pages`、`miniprogram/utils` | 页面、拍照、识别流程和结果展示 |
| `shared/engine` | 配料解析、匹配和营养分级 |
| `shared/cloud`、`cloudfunctions` | 云端公共逻辑和九个函数入口 |
| `database` | 1,200 条配料记录、3,724 个别名、资料来源和集合定义 |
| `scripts` | 编译同步、数据校验及导出 |

修改共享引擎、云端公共逻辑或解释库后执行 `npm run build:shared`。生成文件会被覆盖，请修改源文件。云函数需在同步后再部署。

```sh
npm run typecheck
npm run validate:library
npm test
```

测试覆盖引擎、解释库、云函数逻辑及页面交互，微信接口使用模拟对象。真机相机、云权限、计费和模型实际效果需在自己的环境中验证。

## 结果的使用边界

参考等级是程序按包装读数计算的比较结果，识别存在疑点时也可能显示等级。综合评分采用独立的自定义规则。识别结果可能漏字、错行或读错小数点，尤其不能根据未检出过敏原判断可安全食用。请以实际包装为准。

## 许可与贡献

项目原创代码采用 [MIT](LICENSE)。引用的标准、第三方依赖、商品名称与商标保留各自权利。解释库的来源见 [sources.json](database/sources.json)。提交问题时请用脱敏样本，避免附带密钥、用户标识和真实上传链接。
