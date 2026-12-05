# 本机审计接口

## 付款邮件与所附原件

付款受理及补件支持 EML。员工在本机使用 `/api/employee`，财务使用 `/api`，企业成员使用 `/api/w/{workspace}`。员工只可读取本人提交的单据。企业写请求使用当前会话的 CSRF 令牌。

| 请求 | 返回内容 |
| --- | --- |
| `POST /payment-mails/preview` | multipart 的 `file` 为一封 EML。返回信头、正文版本及业务附件清单，含序号、文件名、字节数及 SHA-256。用于提交前核对资料目录。 |
| `POST /payment-requests` 或 `POST /cases/{id}/supplements` | 原有 `files` 字段接收 EML。依上传顺序展开该邮件中直接随附的 PDF、Word、XLSX 和图片。纯文本与 HTML 正文保存在原邮件中。每份业务原件的可选 `mail_source` 含 `name, sha256, size, part`。 |
| `GET /cases/{id}/payment-mails/{sha256}` | 核验原始邮件后返回来源目录。附 `rev` 核对当时底稿。清单中有 `doc` 的附件参加本次审核，补件时未沿用的原附件仅在来源目录中列名。 |
| 同一路径传 `part=N&line=L` | 返回该正文版本中涵盖指定行的最多 40 行，含正文摘要、行号和总行数。HTML 仅展示文字。 |
| 同一路径传 `attachment=N` 或 `download=1` | 前者返回本次提交的指定附件，后者下载完整 EML。下载响应附 `X-Original-SHA256`。 |

`part` 从 1 起算，纯文本正文、HTML 正文和附件共用原始 MIME 顺序。同名文件按序号分别引用。未支持的条目或损坏的编码会使整次提交失败。单案最多 12 份展开后的业务原件，单文件最多 16 MiB，48 MiB 的整案额度包含原始邮件与展开的业务文件。

F15「随附邮件的付款说明」按每封邮件出具人工核验事项。专家输入包括每封邮件至多两种正文版本的摘录和已提交附件的摘要。完整邮件与各附件分别归档。财务签收、报告和证据包核对来源关系。证据包以 `mail-originals/{sha256}.eml` 留存原邮件，补件前案使用 `supplement/mail-originals/`。

### 引用邮件正文并退回补件

财务可在 F15 检查的处理记录中引用具体正文行，并选择同一封邮件中参加本项检查的一个附件。位置格式为 `mail-line/{原始邮件SHA-256}/b{正文项}/l{行号}`，附加 `/a{附件项}` 时同时引用该附件。正文及附件共用原邮件的 MIME 序号，正文行号自 1 起算。

| 操作 | 请求和核对内容 |
| --- | --- |
| 核对原行 | `GET /cases/{id}/reports/{rev}/review-sources`，传 `finding`、`basis` 及 `mail_ref`。服务端从原始 EML 读取该版本，核对正文行、所属检查及所选附件。返回的 `kind=mail_line` 凭证包含原文、正文版本、位置、原始邮件和正文摘要。 |
| 保存人工记录 | 向该版本 `/review-log` 提交 `sources: [{"ref":"…"}]`。同条记录至多 8 处。原文及摘要均由服务端读取。 |
| 指定补件要求 | 退回签收时传 `return_target: {basis, finding, mail_entry}`。`mail_entry` 是同一底稿、同一 F15 检查下已保存的备注或复核记录序号。签收冻结原文、附件、财务核实要求及登记人。 |
| 员工回复 | 员工通过自己的单据读取签收的 `return_target.kind=mail_lines`，通过 `payment-mails/{sha256}?rev=…&part=…&line=…` 回看原行。补件表单的 `point_replies` 可关联该记录序号、回复及本次资料的编号和 SHA-256。 |
| 复审和归档 | 新底稿 `supplement.mail_followup` 保留前案邮件要求，`point_replies` 保留员工实交资料。签收报告链接使用 `rev`、`mail_finding` 和 `mail_ref`。离线验包从本案或前案的原始 EML 复算所引正文和所选附件。 |

## 法务合同登记

本机使用 `/api/contract-reviews`，企业在 `/api/w/{workspace}/contract-reviews` 下使用相同路径与 CSRF 保护。新合同登记时按公司策略默认通过，台账留存该决定、原件和法务追加的签收意见。以下操作都在本地完成，使用合同模块无需模型密钥。

| 方法和路径 | 用途 |
| --- | --- |
| `POST /contract-reviews` | multipart 上传 `title`、1 至 12 份 `files`，可填 `counterparty`、`reference`。本机填写 `submitter_name`，企业从登录账号取名。支持 `Idempotency-Key`。 |
| `GET /contract-reviews` | 按 `q` 检索名称、编号或相对方，`status=all/pending/approve/return` 筛选，`page` 翻页。 |
| `GET /contract-reviews/{id}` | 合同登记资料、原件清单与 SHA-256，以及人工签收人、时间、结论、意见和所引原件。员工只能读取本人登记的合同。 |
| `GET /contract-reviews/{id}/documents/{doc}` | 验证摘要后提供原始文件。PDF、JPEG、PNG、WebP 可用 `?view=1` 在浏览器打开。PDF 的 `/pages/{number}` 返回本机渲染的 JPEG，响应头含 `X-Original-SHA256` 和 `X-Document-Pages`。 |
| `POST /contract-reviews/{id}/decision` | 审核人提交 `decision=approve/return`、`note`、`document`、`sha256`，可填 `location` 记录条款位置。本机填写 `reviewer`，企业按账号签收。重复提交同一决定返回已保存结果，意见或所据原件冲突返回 409。 |

合同审核与付款审核使用各自的记录编号和决定。企业合同原件计入存储用量，模型用量及付款任务数由付款审计单独计量。备份会校验并复制 `contracts/` 下的原件，旧库可按原格式恢复。[部署与备份](saas.md)

## 付款申请

`POST /api/payment-requests` 接收 multipart 表单。企业使用 `POST /api/w/{workspace}/payment-requests`，沿用登录会话和 CSRF 校验。表单包括 `title`、`submitter_department`、至少一份 `files` 和一个 JSON 字符串字段 `payment_request`。本机另填 `submitter_name`，企业版从登录账号取名。创建返回 HTTP 202 和任务 `id`。使用相同的 `Idempotency-Key` 重试可取得原任务，内容、部门或分款变动时返回 409。

### 按费用填写收款分配

员工新建通用或批量付款时提交 `expense_lines`。费用项目及申报金额填在费用行，每笔实际支付的收款人、金额、账号、合同编号及票号填在该行的 `allocations`。本机员工使用 `POST /api/employee/payment-requests`，企业员工使用所在工作区的付款申请入口。

```json
{
  "payer": "演练采购公司",
  "currency": "CNY",
  "total": "5000.00",
  "expense_lines": [
    {
      "description": "现场服务费",
      "amount": "5000.00",
      "allocations": [
        {"name": "演练甲服务公司", "amount": "3000.00", "reference": "HT-A", "invoice_id": "00000000000000023911"},
        {"name": "演练乙服务公司", "amount": "2000.00", "reference": "HT-B", "invoice_id": "00000000000000023912"}
      ]
    }
  ]
}
```

申请最多包含 100 笔收款分配。服务端按整单中填写的收款人全称区分 `payment_type`。同一名称为 `general`（通用付款），多个名称为 `batch`（批量付款）。同一名称使用不同账号或合同号时，分别保留支付去向。相同费用名也可分行申报。服务端从费用分配生成兼容旧接口的 `recipients` 汇总。

规则版 `2026.12.04.11` 开始，F16 将每条费用的分配金额按分加总，与该行独立填报的金额核对。报告的 `expense_review.expense_lines` 保留申报顺序、费用行结论和每笔分配所引的规则。`allocations[].attention` 指向该笔分配需要核对的发现。`approval_holds` 列出阻止整单通过的明确问题。浏览器、签收接口和离线证据包均可核对这些发现。

底稿链接 `?rev=1&expense_line=1` 定位费用，`?rev=1&payrow=2&quality_tab=rules&quality_fee=payment%2Fexpense%2F2%2F1` 定位该笔收款分配。费用视图合并其引用的原件。分配视图展示与这笔分配有关的规则实际引用的页。执行中的费用可通过 `?run=1&expense_line=1` 跟进，底稿出具后链接定位到同一费用。

对 F08、F09 的具体分配退回补件时，向签收接口提交 `decision=return` 及 `return_target={basis,finding,expense}`。其中 `basis` 为底稿摘要，`finding` 为该版规则发现 ID，`expense` 为发现所引的分配键。退回决定归属整单，员工可保留其他凭证、替换有问题的原件。新单的 `supplement.expense_followup` 给出原退回目标、本次检查及其引文。无法唯一匹配的分配保留待核状态。

### 初核直接退回多笔费用或分配

财务从单头或审核对话起草整单退回时，使用 `GET /api/cases/{id}/reports/{rev}/return-items?basis={sha256}` 读取本版可发给提单人的事项。F08、F09、F10、F12、F13、F14、F17 的每项须能对应到一笔费用分配。票面金额和差额须有唯一可核对的项目行。读取其他版次的摘要返回 409。从对话进入时，页面校验提问所指的费用分配和检查编号，预选这项及本版已阻止签收的可发送事项。财务确认最终选择后才发出签收请求。

在 `POST /api/cases/{id}/signoff` 中提交 `decision=return`、退回原因，以及 `return_target={"kind":"expense_items","basis":"…","findings":[…]}`。所选事项须非空、互异且属于本版候选。F 类事项用检查编号字符串。服务端从底稿重建补件要求，校验原件、页图和所引文字，随后一并保存签收及处理记录摘要。只发送整单意见时省略 `return_target`。原有按单项费用、验收选区或邮件原行退回的请求格式仍适用。

从 `2026.12.05.11` 起，I02 与前案的发票标识相同或仍待核实，且 F08 已将本次发票对应到具体分配时，每笔分配单独列为候选。同一检查可以选一笔或多笔。每笔传入 `{"finding":"I02-27","expense":"payment/expense/2/2"}`。从右侧同票卡起草时，仅预选点名的分配。若属同号异代码且已排除，该分配没有此项退回候选。

员工自己的付款详情在 `decisions[].return_items` 返回签收时选中的事项，每项包含费用序号、收款人、分配金额、账号尾号及已有的原件行。员工用 `return_rev`、`return_item`、`return_line` 打开该项所引的原页。补件底稿的 `supplement.return_items_followup` 按原来的每笔分配、每条规则返回新旧依据。相同费用和收款信息存在歧义时，匹配状态为 `ambiguous`，需要财务核实。两项费用即使引用同一规则，也分别保留结果。

I02 的员工原页使用 `return_rev`、`return_item`、`return_expense`、`return_ref` 四项参数。服务端核对所属员工、签收版本、分配、原文引用与文件摘要。票号来自本单上传材料，另附该分配对应的票面项目行。对于已由财务核图确认的照片，原页引用可只到页，此时省略 `line` 和 `quote`。原始签收与补件后新出具的同票结果分别保留。

从 `2026.12.05.09` 起，员工在补件时可以指定哪笔新分配对应原退回项。读取已签收决定的 `rev` 和 `return_basis`，在本次 `payment_request` 中提交可选的 `allocation_links`。

| 字段 | 来源和含义 |
| --- | --- |
| `parent`、`rev`、`basis` | 退回付款单 ID、签收版次和该版底稿的 SHA-256。第二人复核退回时取复核签收版 |
| `items[].previous` | 已签发的 `return_items[].expense` 或单项 `return_target.expense`。同一分配有多条退回规则时填一次 |
| `items[].expense`、`items[].allocation` | 本次提交的费用序号，以及该费用下的分配序号，均从 1 开始。一笔旧分配最多指定一笔新分配，每笔新分配只能被指定一次 |

员工在补件详情的 `submitted_allocations` 查看自己的申报回执。财务在 `return_items_followup`、`peer_return_followup` 或单项 `expense_followup` 查看 `declaration`、本次实际执行的规则状态及原件位置。`declaration.changes` 记录两版申报字段的差异，账号保留尾号。已指定分配但本版没有相应检查时，状态为 `unchecked`。未指定的事项按原有身份字段核对，无法唯一对应时保留人工核验。签收决定仍针对整张付款单。

财务工作台的补件复核使用已发布的退回对照和本版 `findings`。在 `/workpaper/<case_id>` 或对应的企业底稿路径中，`rev`、`quality_tab=rules`、`recheck_basis`（本版底稿 SHA-256）、`recheck_finding`（本版规则结果 ID）可定位到「其余异常」。要指定某笔分配，同时传 `payrow` 和 `quality_fee`。同一项结果用于多笔分配时，单笔链接只定位到原退回对照尚未覆盖的用途。这些参数也可用于财务走查意见的 `context`。保存意见时，摘要不符返回 409，结果或分配与底稿不符返回 404。

从「原退回」回访时，使用 `rev`、`quality_tab=rules`、`recheck_basis`、`recheck_return`（原签收要求引用的检查 ID）和 `recheck_origin`（原退回分配键）。一项原检查可以点名多笔分配，后两项共同标识一条要求。可选的 `payrow`、`quality_fee` 取自该条要求在补件版中已对应的分配。没有唯一对应时，链接保留整单范围。保存走查意见时服务端核验当前底稿摘要、原要求及所选对应关系。退回时的原件引用采用该要求记录的 `source_rev`，签收入口采用退回签收版次。

在同一条原要求内，可加 `recheck_source=previous.N` 或 `current.N`。N 从 1 起，分别指原签收要求或本版对应检查的归档原文引用顺序。本版引用须与实际出具的规则、结果及分配相符。保存意见时，服务端用归档文件名、原文版次、页行或工作表单元格生成位置文字。引用格式错误返回 400，序号超出范围或本版没有对应检查返回 404。省略该参数可记录对整条退回要求的意见。

### 提单人申报的附件用途

从 `2026.12.05.01` 起，提单和补件接受可选的 `payment_request.attachment_uses` 数组。每份原件最多填一项。财务工作台和本版 HTML、Markdown 报告均可查看归属。质检卡的证据仍取自该版规则实际引用的原页。

| 字段 | 取值 |
| --- | --- |
| `doc` | 本次提交的原件编号，如 `d02`。先按前案原顺序排列沿用件，再按上传顺序排列新文件。EML 按预览返回的附件顺序展开，同名附件各占一个编号。 |
| `sha256` | 该份原件字节的 SHA-256，64 位小写十六进制。EML 中选择附件时取该附件的摘要。服务端校验编号和摘要。 |
| `kind` | `contract` 合同、`invoice` 发票、`acceptance` 验收资料、`roster` 具名清单、`voucher` 汇总凭证、`authorization` 收款授权、`combined` 组合资料或 `other` 其他凭证。 |
| `targets` | `[]` 表示员工明确指定整单。以 1 为起点，`[{"expense": 1}, {"expense": 2, "allocation": 1}]` 表示整条费用 1，加上费用 2 的第 1 笔分配。按收款行提交的旧格式按行顺序展开费用，每条费用有 1 笔分配。 |

同一条费用可勾选多笔不同的分配。选中整条费用时已覆盖其下全部分配。引用越界、重复、在同一费用上重复覆盖、摘要与实物不符均返回 400。改动申报用途参与提交幂等校验，复用已受理的键并改变用途返回 409。

新建付款时省略某份材料表示未标注。补件显式提交数组时以本次提交为准，提交 `attachment_uses: []` 可清空全部标注。旧客户端补件若省略整个字段，服务端仅随保留的原件和同一付款主体继承原标注。费用或分配级标注还要求费用、收款明细与前案一致。替换件可按本次编号和摘要重新指定。核验包会比对本版付款申请、提单原件清单与底稿，补件包还封存所引的退回版本。

### 在所选费用的申报附件中定位原文

`GET /api/cases/<case_id>/reports/<rev>/declared-citations?basis=<底稿摘要>` 供财务和财务负责人查看。企业路径使用 `/api/w/<wid>/cases/` 前缀。默认读取整单。传 `expense_line=1` 读取第 1 条费用，再附加 `expense=payment/expense/2/1` 可限定为该费用下的一笔分配。旧收款行视图可单独传 `payrow`。

返回的 `files` 只包含提单时给所选范围标注过的原件。每个文件提供 `doc`、`sha256` 和 `positions`。每个实际引用页列一个入口，带物理页号、页图摘要、发现 ID 和适用范围，能核对归档原文的另带行号。首选入口优先定位本费用或分配引用的明细、条款和验收意见。收款行共用、整单引用标明各自范围。同一页的其他发现可通过 `page-citations` 查看。员工标注文件而质检没有相应引文时，`positions` 为空。

`rev` 和 `basis` 标识正在看的底稿。二人复核时，`source_rev` 和 `source_basis` 标识实际执行检查的版本。非法参数组合返回 400，缺少审核权限返回 403，所选费用或分配不存在或互不匹配返回 404，底稿、原件、页图或引文校验不一致返回 409。

### 具名清单的逐笔金额检查

规则版 `2026.12.05.04` 起，批量付款附有申报为 `roster` 的资料时，F17 在申报范围内逐笔核对收款人和金额。范围可以是整单、费用或指定分配。只有同一具名行和金额表头可定位、人民币口径明确、归属唯一时才按分比较。清单原文可附费用项目。同名多行、币种不明、存在未能排除的扫描页或待核 Word 批注修订时，发现为 `missing`，并给出待核原因。唯一原行上的金额差异为 `issue`，列入整单 `approval_holds`。F08、F09 继续按发票原件出具各自的结论。

底稿里的 `findings[].roster` 包含分配键、原文行引用，以及核实后的清单金额 `amount` 和差额 `difference`（申报减清单）。未能确定时，金额和差额为 `null`。报告接口的 `roster_sources[发现编号]` 区分 `roster_row` 与 `roster_header`，绑定文件摘要、页图摘要、文字摘要、物理行号及坐标。`declared-citations` 可从分配定位具名行，`page-citations` 可从原页反查使用该行的分配与规则。签收报告、员工补件要求和证据包沿用出具版本，历史底稿按当时的规则复算。

规则版 `2026.12.05.05` 起，付款申请及补件支持直接上传 `.xlsx`，也支持提交含工作簿附件的 EML。F17 对标为 `roster` 的工作簿读取原始单元格。工作表引文额外返回 `worksheet`，其中 `index` 为从 1 开始的数据工作表编号，`name` 为工作表名，`payee`、`amount`、可选的 `project` 分别是收款人、金额和费用项目的 Excel 地址。例如 `{"index":2,"name":"现场服务费","payee":"B6","amount":"D6","project":"C6"}`。金额表头和数据行可以在不同分页，两处分别带有文件、页图和文字摘要。`page`、`line` 沿用底稿分页和引文行编号。

有明确人民币表头的普通数值按分比较。公式的表达式和已有缓存可用于人工核对，文本金额、超过分位的精度、隐藏行列、批注或影响显示的格式会保留待核状态。每页最多排 16 个有数据的行和 8 个有数据的列，跨列分页的工作表由财务核对。归档核验从提交的工作簿重建分页、表头、单元格地址和比较结果。

### 按收款行提交的既有申请

```json
{
  "payer": "青禾演练采购中心",
  "currency": "CNY",
  "total": "11300.00",
  "recipients": [
    {"name": "云桥演练设备中心", "amount": "10000.00", "reference": "YL-HT-071"},
    {"name": "演练运输服务中心", "amount": "1300.00"}
  ]
}
```

`payer` 为单一主体名称，`recipients` 接受 1 至 100 行，每行的 `account`（账号）和 `reference`（合同号）可省略。金额使用大于零、最多两位小数的十进制字符串，当前支持 CNY。可选的 `scope` 选取采购、差旅、回单或履约资料的核对重点。申请总额独立填写，分配不平会出具差额发现，直接签收及第二人复核通过时均会重算并拒绝通过。

同一收款人的设备款、安装费等费用可在该收款行的 `expenses` 数组中分别填报，每项包括 `description`、`amount` 和可选的 `invoice_id`。一笔付款最多 100 条费用。F07 核对各收款行的费用合计，F08 核对每项的票号、购销双方和项目，F09 核对所引票面项目的人民币含税金额。单笔申报唯一对应原行时，金额相同可判相符，超出列出差额，低于票面提示核实分期或部分付款。扫描页、无法唯一归属的项目和缺少明确含税口径的金额进入人工核验。

从规则版 `2026.12.05.08` 起，多笔申报指向唯一的同一票面行且购销双方已核实时，各自的 F09 携带 `shared_invoice`。其中 `members` 列出本单关联分配键，`doc`、`page`、`line` 定位物理原行。`invoice_amount` 是该行人民币含税金额，`claimed_total` 是这些分配的申报合计，`difference` 为合计减票面，三者均为两位小数字符串。超额返回 `issue`，等额和低于票面返回 `missing` 并提示核实分摊依据。这些分配省略单笔 `comparison`，对话记录的 `invoice_items` 在对应项目的 `shared_invoice` 中返回共同金额。同一票号有多份候选原件、多个同名原行或票面身份待核时保留逐项核验。历史归档按出具版本校验，旧版批量付款在新签收时若查明共用原行合计超额，须重新执行审核。

报告接口的 `expense_review.groups` 按原收款行返回费用、各自结论、规则 ID 和原页引文。`group.checks` 和 `expense_review.common` 分别引用收款行和整单的共用规则。F08、F09 可以逐项记录人工复核，处理记录绑定原报告摘要。未拆分的历史提单返回空费用列表，原签收记录可按旧版查看。

工作台查询 `GET /api/inbox?object=payment`。历史资料取 `object=legacy`，省略此参数时兼容旧客户端并返回两类任务。每笔付款台账返回 `payer`、`payment_total`、`recipient_count`，详情 `GET /api/cases/{id}` 返回提单元数据和完整申请。附件分页、进度、各版报告和人工签收共用该任务 ID。本版 `report.graph.payment_request` 及其 SHA-256 与导出包内 `journal.json` 的原申请核对。每行有独立的图节点，可从 F02、F03 回到该行及其原件。[付款审核方法](audit-method.md#付款申请与收款明细)

规则 `2026.11.29.16` 起，图边 `payment_contract_basis` 从收款行指向其唯一匹配的合同。证据包含该行、买方、卖方及填报合同时对应的合同号原文。履约程序只对可归属的唯一合同运行，其余收款行通过 F04 明示待核前提。签收和离线核验会重新检查图边及其引用。涉及部分未归属收款行的旧版底稿可原样复算，重新执行后可据新版作通过决定。

规则 `2026.11.29.17` 起，结构化付款图谱写入 `payment_account_comparison=payment-declared-accounts/1`。对每个涉及多个收款人名称的相同填报账号，第一行以 `payment_shared_account` 边关联组内其余各行，每条边引用两端的提单行编号。比较 6 至 34 位全数字账号，保留前导零，接受数字间的全半角空格与连字符。

每组产生一项 `F05`，状态为 `risk`。`evidence` 按提单顺序列出组内所有 `payment/recipient/{n}`，`scope` 为空。所涉各行的 `payment_rows[].checks` 均含该发现编号，原始账号可在本版 `graph.payment_request.recipients` 中核对。离线验包及申请通过时从提单原记录复核关系、风险、所据行号和文字。旧版可用当时的规则复算。旧提单如有这类共用账号，申请通过前需重新执行审核。

提单可增加 `payment_request.application`。支持 `purpose`（付款事由）、`category`、`cost_center`、`method`（计划结算方式）、`accrual_ref`、`planned_on`、`period_start` 和 `period_end`。日期使用有效的 `YYYY-MM-DD`，费用期间按含首尾日填写。选填字段为空时从原始申请的规范格式中省略。填写的内容随付款申请参与幂等校验、版本摘要、签收重核和证据包导出。

从规则 `2026.12.01.02` 起，填报任一费用期间边界会触发每个收款行的 `F06`。检查通过付款主体、收款人和所填合同号归属发票，比较已核费用发生日与起止日；越界标为风险，期间不全、读数待核或无法唯一归属标为证据不足。底稿通过 `graph.payment_expense_period.pages` 留存相关发票的物理页及日期原行。收款行、原件、日期字段和原规则可随证据包复核。

### 底稿中的付款行

`GET /api/cases/{id}/reports/{rev}` 及其企业工作区接口在外层返回 `payment_rows`。服务端从已校验摘要的同一版 `report` 生成导航，归档与签收继续使用原报告摘要。固定链接 `/workpaper/{id}?rev=2&payrow=2` 可直接打开第二名收款人。企业使用 `/w/{wid}/workpaper/{id}`。

| 字段 | 来源与用途 |
| --- | --- |
| `key` | 新申请取提单中从 1 起算的收款行号。历史资料只列有原件和页图摘要、取证边及回单标题的凭证，键为 `d05` 或合册位置 `unit/d01/p2` 等。 |
| `checks` | 新申请取直接引用该行的 F02、F03、F04 发现。历史资料取能归到该回单的 H05 实付检查。 |
| `terms`、`sources` | 新申请的合同依据。全案仅有一份合同且只匹配一行时，可显示其范围内的 H01 至 H04。合同匹配边引用的买卖双方、合同号等原文放在 `sources`。 |
| `facts` | 本行可预览的原文事实编号。合同检查的补充字段来自本行已定位的资料。历史回单优先打开自身原页，其他回单的字段各归其行。 |
| `cited_pages` | 可选。本行 F03 直接引用、且能归属其验收资料的原页编号，可用于打开附件或记录该页的走查意见。仅有原页时也可以定位。 |
| `title`、`fields` | 历史回单的标题和已定位且取值一致的字段。缺少币种时界面显示「币种待核」，计划中的分期单独保留在合同检查内。 |

走查意见的 `context.payrow` 与 `case_id`、`rev` 一起保存。服务端核对访问范围、该版的付款行及所选原页、引文、检查与行的归属。重开意见时恢复付款行、页签及控件。手工链接拼入其他行的引文或检查时，网页切回整版核对，并说明原因。[本机双收款人案例](http://127.0.0.1:8000/workpaper/7cbce5acf6254d4fad9676cd7e4ef61d?rev=2&payrow=2)

### 付款检查的人工复核

`GET /api/cases/{id}/reports/{rev}/review-log` 返回本版底稿摘要、各项最近复核状态及最近 40 条记录。用末条的序号作为 `?before=序号` 可向前翻页。企业路径沿用工作区前缀。复核签收版可读到转交底稿上的完整处理记录。

传入 `?finding={检查编号}` 可单独翻阅该项的说明、复核和重开记录，支持同时传 `before`。响应的 `counts` 按检查编号统计人工记录条数，`states` 保留最近一次复核或重开的状态。

`GET /api/cases/{id}/reports/{rev}/review-sources?finding={检查编号}` 返回这项检查可引用的原件、来源底稿的 `rev`、`sha256` 和单次选取上限 `limit`。逐项 POST 可传 `sources` 数组。普通原页或字段传 `{"ref":"…"}`，费用发票的行或表头传 `{"ref":"…","expense":"…"}`。一次最多八处。引用归属、原文、文件名、页行和摘要均由服务端从该版底稿及原件核对。整笔备注沿用文本记录。

处理记录中的 `sources` 存放 `payment-review-citation/v1` 快照。每项保留原件及页图 SHA-256，可定位的原行还包括页文字 SHA-256、物理行号和原文。合同、验收字段及整页凭证用 `/workpaper/{id}?rev={rev}&review_finding={检查编号}&review_ref={引用}` 回访。唯一归属某付款行的凭证另带 `payrow`。费用原行沿用含 `expense`、`expense_rule` 和 `walkraw` 的原件链接。第二人签收后，凭证仍指向当时核过的来源版本。

质检清单读取同版报告的 `findings` 和 `review_log`。付款工作台的原件链接使用 `/workpaper/{id}?rev={rev}&walktab=report&preview={ref}`，可加 `payrow` 指定原始付款行。企业使用 `/w/{wid}/workpaper/{id}`。页引用与字段引用分别定位整页和具体读数。字段型走查意见会核对版次、所属付款行、页和原行。

`POST` 同一地址追加处理。传入 `key`（一次提交的唯一编号）、`sha256`、`action`（`review`、`reopen` 或 `note`）、`finding`、`expected`（上次复核或重开的序号，首次为 0）及 `note`。整笔备注的 `finding` 为空字符串。本机填写 `reviewer`，企业使用当前审计账号。新记录返回 201，原样重试返回 200，版本或复核状态落后返回 409。

所有收款行和整笔范围内的风险、问题、缺件都须完成人工复核才能通过。退回或转交可带着未处理项提交。最终签收绑定处理记录摘要，证据包在 `review/entries.json` 保存逐项记录，与原底稿、原判定和签收摘要一起校验。

初核及二次复核共用本版的 `expense_review.approval_holds`。另有 F01 申请总额或原收款行格式的 F07 费用合计不符时，两种签收窗口也会列出该项。财务记录「已复核」后，这些已查明的问题仍须整单退回更正。复核签收版上的问题链接使用 `review_log.rev` 定位转交时的底稿。

保存带引证的记录和作出最终决定时，服务端重新校验相应原件、页图及所引原行。材料与底稿不一致时返回 409。从网页下载签收证据包后，`python server/verify.py <证据包.zip> --rules` 可离线校验原件、人工所引原文及签收摘要，并复算随当前安装提供的规则。

### 付款底稿追问

从规则 `2026.11.29.20` 起，F03 引用本行验收单上影响付款的原页及已核字段。唯一归属的验收单明确写有全部暂缓，或对全部款项同时表示暂缓和同意时，该行列为风险。限定期次、含义待辨或无法定位原行时，该行需补证。单独的同意付款语句仍需与合同、发票和验收前提合核。旧版沿用出具时的规则复算，签收时若发现旧版相符结论遗漏暂缓意见，系统要求重新审核。[合成案例第二行](http://127.0.0.1:8000/workpaper/6d2ae7dd87b549ff8c40b2ab9896d9bd?rev=1&payrow=2)

从规则 `2026.11.29.21` 起，F03 也检查本行验收原页上的范围限制。可定位的「仅作到货签收」等明确限制在验收单唯一归属时触发风险。其余待核的保留意见或验收影像触发补证。底稿保留适用的原页与已定位的事实编号，付款意见和验收范围可分别展开。签收旧版时，若该行原已列为相符且另有未处理的验收保留意见或影像，需重新审核。[第二行的验收范围与原句](http://127.0.0.1:8000/workpaper/6fde7f10f950466f80657ccbdee31537?rev=1&payrow=2&fact=d02%2Fp3%2Ff10)

`GET /api/cases/{id}/reports/{rev}/chat?thread=payment` 读取审计人员在本笔、本版的完整对话。新问题 POST 到同一地址。返回的 `turns` 按时间正序排列，每页最多 20 轮。可用 `before=<当前页最小 seq>` 读取前页。回包含 `older` 与底稿 `sha256`。企业接口使用 `/api/w/{wid}/cases/…`。

已登记费用行的付款单可发送 `{"key":"<请求 UUID>","question":"本笔分配在乙方发票上是哪一行？","scope":"payment/expense/2/1","basis":"<本版 sha256>"}`。每轮的 `scope` 记录提问时选中的范围。客户端从该版 `expense_review.expense_lines` 取费用行和收款分配的 `key`，无需根据收款人顺序推算。

| 提问范围 | 允许引用的资料 |
| --- | --- |
| `payment/request` | 已归档的整单申报、整单结论和检查 |
| `payment/expense-line/N` | 一条申报费用、其下的全部分配及适用检查 |
| 分配的 `payment/expense/I/J` | 指定费用下这一笔分配、直接引用的原文和标明适用范围的共用检查 |
| `document/dNN` | 整单内实际引用这份附件的检查、附件字段及可定位的票面项目 |

底稿摘要不符返回 409，范围键格式有误返回 400，所指费用、分配或附件在该版不存在返回 404。GET 可以重放各范围的问答，模型沿用当前范围的提问历史。响应 `answer.scope` 保存范围和名称。`kind=invoice_items` 时，`items` 按金额检查关联申报分配、票面读数，以及文件、页、行、引文和原件摘要。模型可以选择检查或要求列出本范围内所有已核实的票面项目，服务端从固定版本取数。问题点名具体费用或收款人时，金额卡还需对应这些名称。员工标记一张票的用途后，仍须找到实际引用该票原行的金额检查才能列入。问答回执含模型名、响应编号，上游有请求摘要时记录 `request_sha256`。[范围投影与来源校验](../server/payment_chat_scope.py) · [跨费用、附件与版次测试](../server/tests/test_payment_chat_scope.py)

历史问答用 `payrow` 标明原付款行，历史整笔问答的 `payrow` 为空。旧客户端可以省略 `thread` 读取原整版对话，或带 `payrow` 查看、重试该行当时的问答。

向同一地址 POST `{"key":"<请求 UUID>","question":"第一行的合同号原文是什么？"}`。问题支持 1 至 1000 个字符。返回的 `turn` 包含问题、状态和回答。刷新后可用 GET 继续查看。超时或失败可沿用原键重试。同键请求仍在运行时返回 202，已回答时返回已存回执。同一对话中另一轮正在运行，或同键改写问题时返回 409。

上游模型拒绝服务凭据时，提问接口返回 503，GET 可查到状态为 `failed` 的原问题和部署管理员可处理的错误说明。更新配置并重启后，使用同一请求键重试即可接续该轮。已出具的审核卡和原始提单行均可独立读取。

助手使用本范围内最近四轮已回答的问题与引用。模型从提单行、底稿检查和原文事实的编号中选择，服务端校验引用后留存模型名和响应编号。卡片从固定版底稿读取金额、检查说明和引文，证据不足时返回 `unsupported`。企业对话按工作区和审计人员隔离。人工签收使用原签收接口。[对话实现](../server/payment_chat.py) · [权限、重试与引用隔离测试](../server/tests/test_payment_chat.py)

对较长的底稿，助手优先保留本轮点名的编号、直接引用所问字段的检查和最近问答已选的来源。问题中有明确字段编号时，原文回答只能返回点名的字段，检查回答只能返回直接引用这些字段的发现。任一所问字段超出本版或当前行范围时，回答为 `unsupported`。照片的识别引文可回到原图核对。[按完整编号查证与跨行测试](../server/tests/test_payment_chat.py)

询问执行依据、规则版本或制度出处时，回答可为 `{"kind":"basis","findings":["F03-6"],"rows":[],"facts":[]}`，另含模型与响应编号。客户端按同一版底稿内的检查编号读取 `basis`、`version` 以及归档的制度条目。点名其他行的检查会返回 `unsupported`。点名检查索取原件时，返回的字段须同时属于当前范围并被该检查直接引用。[检查编号与归档依据回归](../server/tests/test_payment_chat.py)

## 验收款补充协议的待盖章记载

自规则 `2026.11.29.13` 起，能核对协议归属、变更范围、期次及双方盖章生效条款时，H04 和对应 H05 可在 `payment_change.seal_notices` 引用明写「待盖章」「未盖章」或「尚未盖章」的签章栏。`side` 指甲方（`buyer`）或乙方（`seller`），`notation` 与 `signature_ref` 记录栏内用语和事实编号。`stated_on` 与 `date_ref` 仅取同份协议同一方可核对的日期。缺少这样的日期时，两项为 `null`。

上述待盖章记载和同一方的盖章日期并存时，图边 `compares_amendment_seal_date` 连接两行，并附协议生效条款的事实编号。本期条件及有据可归属的实付提示文书风险，实际生效日仍待人工核验。只有待盖章记载时可定位缺件。争议或多义原行保留原有待核处理。专家输入、签收校验和离线重放均核对所引记录。[两份协议的固定底稿](acceptance.md#补充协议注明待盖章且列有盖章日期)

从「起草补件意见」记录产品走查时，`anchor` 如 `amendment-seal-H05-8-seller`。保存时服务端核对版次、期款、签署方及对应的审计依据。即使后来人工退回了补件，从意见清单仍能回到当时的签章核对栏。

## 回单付款日与补充协议盖章栏日期

规则 `2026.11.29.12` 可在 H05 的 `payment_change.recorded_order` 保存本笔日期核对。须能定位生效后适用的验收款变更范围、同一协议的甲乙方盖章日期及本笔成功回单的付款日。回单须与合同、收付主体及期次对应。`latest_on` 为两个盖章栏所列日期的较晚者，`days` 为本笔付款日减去该日期的自然日数。`evidence` 依次引用甲方日期、乙方日期及本笔付款日的事实编号。日期相同只能确定是同一天。

`payment_change.applies` 和 `effective_on` 继续记录适用版本与生效依据。签署凭证待核时，即使能算出日差，仍可为 `pending` 与 `null`。缺少任一可核验日期时不出具 `recorded_order`。同一期的多张回单各有其 H05 和 `paid_ref`。签收和离线校验均核对本项发现、三处图谱引文及专家收到的日期比较。旧底稿使用出具时的规则重放。[两笔回单及各自原件](acceptance.md#同一期验收款跨过补充协议所列盖章日)

## 检测报告的代收权限与终验签认

自规则 `2026.11.29.10` 起，合同指定收件人与签收单所列姓名不同时，`report_reference.receipt_record.signers.receipt.mandate` 可记录一份采购方出具的书面委托。签收记录中的文件摘要须与检测报告原件相符，委托书上的合同号、采购方和所办报告须能逐行核对。存在附带条件、变更、多份待区分委托书或无法定位的文字时，保留人工核查。

`scope` 区分签收（`receipt`）和递送（`dispatch`）。`timing` 按登记签收日及委托书上的出具、起始、截止日期计算，取值为 `inside`、`expired`、`before`、`issued_later` 或 `same_day`。`days_from_end` 是签收日减截止日的自然日数。只有受托人姓名相符、权限为签收、登记日在期限内部且委托书所载状态为“有效”，才给该笔签收提供书面依据。同日的先后次序、签章真伪及委托的实际效力均留待审阅。H05 的 `inspection_report_dates[].receipt.signers` 保存本期核对结果，图边 `compares_report_receipt_mandate` 将授权权限原行连到签收单收件人原行。

自 `2026.11.29.11` 起，若同一受托人还出现在终验签认栏、合同另有具名终验人且委托书明文排除终验签认，`signers.acceptance.mandate_limit` 记录 `doc`、委托书 `number`、排除权限的原文 `quote` 和六个原行编号 `basis`。H02 列出合同指定人与实际签认人，并引用该项限制。图边 `limits_report_receiver_acceptance` 从委托书的附加限制指向验收单的签认栏。已出具的底稿按各自的规则版本重放。[四组水印核对](acceptance.md#报告代收委托与终验签认)

## 签收报告和签认终验的姓名核对

规则 `2026.11.29.08` 起，`report_reference.receipt_record.signers` 可分别记录 `receipt` 和 `acceptance`。每项的 `expected`、`actual` 是合同指定姓名和对应单据栏目内的姓名，`state` 为 `same` 或 `different`。`clause_ref` 与 `signed_ref` 指向两处原行，终验记录另带 `scope_ref` 指向验收范围。人员约定有替代、资料有变更或缺少可核对的原行时，相应事项留待人工核查。

图边 `compares_report_receiver`、`compares_report_acceptor` 各自从合同条款指向对应单据的姓名，依据包含所引报告、合同号和双方材料中的采购方。与验收款相关的 H05 在 `inspection_report_dates[].receipt.signers` 留存本次比对。H02 可单独引用终验签认及范围。规则 `2026.11.29.09` 可识别旧提取中归于“其他”的完整收件人行，须有与同一原件、页图相符的人工确认记录。走查意见保存本版事实编号或签收单原行编号。[三案与原件入口](acceptance.md#检测报告收件人与终验签认人)

## 检测报告签收单与本期付款

规则 `2026.11.29.07` 可将独立的单页文字 PDF《检测报告签收单》或《检验报告签收单》记入 `report_reference.receipt_record`。匹配依据包括验收签名所引报告号、所签原件的合同号、采购合同及所签验收单的采购方、签收单原页的收件单位。签收单须有可辨认的收件人、肯定的收件状态及唯一的完整签收日期。多份待区分的签收单、收件主体不一致、撤回、日期冲突或缺少可定位原行时，交人工核查。

相关 H05 的 `inspection_report_dates[].receipt` 保存签收单 `doc`、可回到原件的 `source_ref` 和 `state`。签收单列出的 SHA-256 与原件一致时为 `same_file`，只按合同号、报告号和采购方核对时为 `by_number`。这两种情形记录 `received_on` 及其减付款日所得的自然日数 `days`。摘要冲突为 `different_file`，所记签收早于出具为 `before_issue`，均转人工核对。出具日期与回单日期的原有日差仍单独保存在上层 `days`。

图谱中的 `inspection_receipt_line` 引用签收单的物理原行，保留文件和页图摘要、行号、引文及定位框。签名核对和走查意见均检查该版底稿的依据。签收单记录的是单据记载，收件人身份、签收权限、是否有更早的收件及终验确认仍由审计员查验。[三份水印底稿](acceptance.md#所引报告的签收记录与验收款)

## 验收款所引报告的出具日

自规则 `2026.11.29.06` 起，已按签名报告号和所签原件合同号匹配的单页文字 PDF 可带有 `report_reference.issued_ref`。它指向 `inspection_report_date` 节点。原页通过 `contains_inspection_date` 关联该行，日期通过 `inspection_date_basis` 关联合同验收签名所引用的报告。完整、唯一的报告日期、出具日期或签发日期可用于核对。有重印、补发、暂定、异议或多种出具日期记载时交人工判断。

当合同明确以验收合格为期款条件，且回单有可核对的合同号、期次、成功交易和付款日时，H05 可保存 `inspection_report_dates[]`。每条包含所引报告 `reference`、出具日期行 `report_ref`、回单日期字段 `paid_ref`、期款条款 `clause_ref` 和两个 ISO 日期 `report_on`、`paid_on`。`days` 是报告日减付款日所得的自然日数。正数触发付款时点风险，同日保留日内顺序待核。专家程序输入保存同一组来源和日差。资料实际收件及终验签认时间仍需查验。[三案原件与结果](acceptance.md#报告出具时间与第二期验收款)

## 多份附件中的签名所引报告

自规则 `2026.11.29.05` 起，同类报告并存时，程序用签名中明示的完整报告号和所签原件上的合同号逐份核对。唯一对应时，`report_reference.candidates` 只含所引原件，`other_reports` 保存其余可辨认附件的原页和编号。图谱通过 `distinguishes_inspection_report` 记录区分所据的签名、合同号字段、附件及原页。同号同合同、编号不全、有替代说明或还有待辨认的相关原件时保留人工核查。

另附报告的 `issued` 可以保存可定位的报告日期、页行原文和坐标。若合同号一致，且 H05 本期回单的实际付款日已确认，规则可注明另附报告日晚于付款的天数。走查时，报告日期的 `raw_ref` 指向该附件自身的行，付款日的 `params.fact` 指向本期回单。所引报告的 `coverage` 和逐台读数只属于对应的原件。[合成对照案例](acceptance.md#同一合同的两份检测报告)

## 签名所引报告中的单机测温

从规则 `2026.11.29.03` 起，`report_reference.coverage.readings` 可以保存 `inspection-report-readings-v1`。规则从编号和合同号均已对应的独立单页文字 PDF 重读「单机测温」等原栏。每个 `rows` 元素有物理行号、原文、坐标、设备编号、读数以及 `on_receipt`、`within`。数值比较使用十进制定点数，支持合同的含等号上限和下限。适用条件或设备归属待核时，`within` 为 `null`。

| `state` | 含义 |
| --- | --- |
| `outside` | 对应本批的原行读数超出合同与验收单共同确认的限值。若报告还明确称所检设备符合约定值，`conclusion_conflict` 为真。 |
| `within` | 所列不同设备的读数均在该限值内。整笔终验和期款仍需结合签认等条件判断。 |
| `identity`、`repeated`、`records` | 分别为设备编号未对应、同号多条记录、记录行数与自报台数不一致。 |
| `review` | 已定位原行，检测依据、单位、有效测次、清单或报告内容仍待人工核实。 |

从附件页沿 `contains_inspection_reading` 可取得形如 `inspection-report-line/d05/p1/l12` 的节点。沿 `inspection_reading_basis` 可追到引用它的签名报告，沿 `supports_result` 可找到具体发现。合同限值、所签验收单采用的限值和设备清单保存在同一引用的 `coverage.basis`。专家输入与底稿均保留这些来源，复算会从提交原件重建。

规则 `2026.11.29.04` 支持从新上传的合同抽取并定位交付清单字段 `ordered_serials`。其中的设备编号可与验收单 `delivered_serials` 核对。字段 `inspection_required_serials` 专用于合同明确指定必须检测的设备。旧底稿可沿原有字段、原标签和准确页行核对其交付清单。

## 所引报告的检测范围

自规则 `2026.11.29.02` 起，报告编号和合同号都与签名所引材料对应时，`report_reference.coverage` 可保存 `inspection-report-scope-v1`。其中 `report_rows` 是附件中实际定位的项目、范围及数量行，包含原话、物理行号和坐标。`basis` 引用同版合同与所签验收单的事实。关系 `inspection_scope_basis` 从这些事实指向签名所引报告。

`received`、`ordered`、`reported`、`required` 分别表示验收实收、合同交付、报告检测、可确定的合同应检下限，单位均为台，缺项为 `null`。报告与合同和验收属于同一项目、全批终验、检测口径和下限均有唯一原文支持时才计算 `difference`。此核对适用于可定位的单页文字 PDF 和明确的逐台或最低抽检测温条款。复杂图文、补充协议、分批交付及有争议字段留待核对。

| `state` | 含义 |
| --- | --- |
| `short` | 本报告列出的台数低于约定下限，差额进入相应验收与期款的风险发现。 |
| `count_only` | 报告所列台数达到下限，设备对应关系、逐台实测值及终验结论仍需人工校验。 |
| `sample` | 原文提及送检样机或样品，缺少可比对的检测台数。 |
| `review` | 可查看已定位的原文，数量或适用条件仍待核实。 |

走查意见可以用 `raw_ref=inspection-report-line/d05/p1/l7` 固定到本版报告第 7 行。点合同或验收字段记录意见时使用 `params.fact` 和原页行号。从「已记录」返回时使用保存的版次。

## 验收签名引用检测或检验报告

规则 `2026.11.29.01` 对能够从所签修订中完整读出「终验质量结论以正式检测报告为准」等明确表述的验收或复验 PDF 出具 `signed-pdf-purpose-v3`。适用签名的 `report_reference` 保留所引种类、所引编号、所签验收单的合同号及字段位置、候选报告和核对状态。旧版仍使用各自出具时的记录。

候选来自提交的独立单页文字 PDF，程序从原件重读可定位的标题、报告号、合同号和结论，记录页码、行号、原文、矩形及文件和页图摘要。可唯一定位且两个完整编号分别相同为 `matched`，同合同下报告号不同为 `different`，合同号不同为 `other_contract`。多份候选仍待辨认、所引编号不完整、归属待核和未定位到可核原页分别记为 `multiple`、`unidentified`、`uncertain` 和 `unlocated`。扫描件、Word、多页或带图形的报告由审计人员核对。各状态均保留终验人工校验。

从签名节点沿 `requires_inspection_report` 可查这次引用。附件页通过 `inspection_attachment_page`、合同号字段通过 `inspection_contract_number` 指向同一条引用。每项使用该引用的发现保留 `supports_result` 关系及专家所见原文。走查意见的 `raw_ref` 形如 `inspection-report-line/d05/p1/l3`，须对应所选底稿版本实际引用、可定位的原文。[本机案例](acceptance.md#验收签名所引的检测报告)

## 同份 PDF 的多次签名

从规则 `2026.11.28.28` 起，审计底稿中有多次签名的可核原文时，`policy.signature_purposes` 和同名图谱记录使用 `signed-pdf-purpose-v2`。每次签名的记录编号形如 `signature-purpose/d02/r2`，包含该次修订号 `revision`、签名域、证书指纹、原文、覆盖级别 `coverage`、修订的字节数 `ends_at` 和该文件修订的 SHA-256（`signed_sha256`）。`original_sha256` 指向整份提交件。仅有单签原文的底稿沿用 v1 字段与定位链接。[技术依据](../3rd/pdf-signature-review.md)

逐次核对要求资料属于单一材料类型，整个文件有当前签名，各已填签名的签名域和修订可唯一识别。核查器从各自的完整修订中读取原文，核对该次签名及证书，并区分 `ENTIRE_REVISION` 与 `ENTIRE_FILE`。可完整转录的签名原因逐条进入专家输入。较早版之后另有未签修改、签名域归属不清、复合材料等情况由相应原件检查提示复核。[样本中的检查与期款](acceptance.md#一份验收报告的两次电子签认)

`GET /api/cases/{id}/reports/{rev}/documents/{doc}/signed-revisions/{edition}` 提供所选底稿所引的 PDF 修订，企业接口使用同一工作区的 `/api/w/{wid}/cases/…` 前缀。服务端重新读取完整提交件，核对该次签名的文件修订、摘要和归档原文。下载的 ETag 是 `signed_sha256`。查不到该修订返回 404，证据不一致返回 409。走查定位在文件号后增加修订号，例如 `signature-purpose-H05-8-d02-r2`。[下载该次所签修订](http://127.0.0.1:8000/api/cases/c8c3820bcc794d2eb5cf96ca25a65594/reports/6/documents/d02/signed-revisions/2)

## PDF 签名所声明的范围

`graph.signature_purposes` 和 `policy.signature_purposes` 使用 `signed-pdf-purpose-v1`。适用对象为能唯一识别为合同、验收报告或复验报告的独立 PDF。要求恰有一个已填写的签名，覆盖本次提交的全部字节，且签名域中有可完整读取的签名原因 `/Reason`（最多 512 个字符）。每条记录保留 `doc`、`role`、签名检查记录 `source`、原件 SHA-256、签名域、文件修订、证书指纹和原文 `reason`。[原件检查](../server/signature_purposes.py)

完整原文符合已列举的到货数量限制时，`scope=quantity_only`。其余可读原文按 `as_stated` 转录。H01 核合同，H02 核验收，H04、H05 仅在本期直接引用该签名检查时使用上述记录。发现中的 `signature_purposes[]`、专家输入和图谱的 `declares_signature_purpose`、`supports_result` 可沿引用回到同一文件。签署人的权限、合同效力和实际验收范围仍需相应业务依据。[验收款样本](http://127.0.0.1:8000/workpaper/3cdebd4a79be4976aa89e1cd2c028a35?rev=8&view=payment-checks&stage=H05-8)

自规则 `2026.11.28.27` 起，出具前重新读取签名原件并核对记录、图谱和专家输入。`POST /api/cases/{case_id}/reports/{rev}/replay` 会在校验通过后复算，返回 `verified`、`mismatch` 或 `unavailable`。在底稿控件留意见时以 `rev`、检查项和文档标识定位签名属性，例如 `view=payment-checks&stage=H05-8`、`anchor=signature-purpose-H05-8-d02`。这种位置属于文件属性，保存时校验该版所引文件及检查项，页码和行号留空。[两案归档记录](acceptance.md#签名只确认到货数量时的合同与验收款)

## 银行回单户名与模型分类

自规则 `2026.11.28.24` 起，已出具底稿可包含 `policy.bank_party_readings = printed-bank-party-roles-v1`。`graph.bank_party_readings.rows[]` 记录本笔银行回单上的付款或收款户名。每条包括模型字段 `model_role`、实印栏名对应的 `printed_role`、原行及取值、原件和页图摘要、物理页行、行框和候选字段编号。当有唯一原生行、可核对的模型初读与独立复读、字段分类分歧，且实印栏名仍缺失时，状态为 `pending`。H05 的同名字段列出本笔引用的原行节点，专家输入保留比较依据。[核对程序](../server/receipt_parties.py)

审计员在当前待验收版可从这项检查打开原行并提交字段更正。归档确认来自本案、该页的同一条候选记录后，新版可列为 `corrected`，并按更正后的材料重算期次。归期结果在 H05 的 `stage`，合同与验收等前提另见该项 `status` 和 `evidence`。走查意见沿用所选原件的 `case_id`、`rev`、`doc`、`page`、`line` 和 `params.fact`。本机演练中回单与合同分别链接 `d04/p1/f3` 和 `d03/p1/f3`。[从两张原件分别记录意见](interaction-design/README.md#在页面上记录走查意见)

## 分批签认、单独终验与质保金

规则 `2026.11.28.23` 使用 `contract-delivery-batches-v8`。H02 的 `batch_acceptance.separate_final.signatures_on_batches[]` 记录应参加终验、且能在对应分批单找到签认的人员。每项含 `name`、`batch_index`、分批单 `unit`、合同分批名单 `clause_ref`、验收范围 `scope_ref`、批次单号 `number_ref` 和具名签认 `signature_ref`。终验单自身的签认结果见 `records[].signing.signed` 和 `missing_names`。

图谱关系 `final_name_on_batch_record` 从合同终验名单指向分批单签认栏，保存批次和支持该归属的原行。以终验合格日起算且起点待核的质保期款，在 H04 和已有回单的 H05 上提供 `final_signature_condition`，含所据终验单 `receipt`、终验名单 `clause_ref`、起算条款 `term_ref`、`missing_names`、`batch_signatures` 和证据引用。专家输入、签收校验与离线重算使用当版记录。[R11 证据包](http://127.0.0.1:8000/api/cases/6113c3a65213496e99defd63d70e213a/reports/11/bundle)

## 代用批准文件的签署异议

规则 `2026.11.28.19` 使用 `inspection-coverage-v6`。在本来可作日期核对的设备代用案中，如果对本份补充协议的状态、采购方或供应方签章仍有字段异议，相关 H02、验收期 H04 和成功实付 H05 改记 `substitution_review`。其中 `unit`、`condition` 和 `decision` 分别指向协议、合同前提和协议决定。每项 `objections[]` 的 `field` 是被质疑的栏位，`ref` 指向实际被标记为 `disputed` 的观察。模型把签章抄成用印名称或其他字段时，有准确行号和原文也能关联到该栏。无法定位的争议摘录可按本份协议的具名字段保留待核。

图谱关系 `disputes_substitution_filing` 从异议观察指向决定行，依据依次为观察、合同条款和决定。专家输入和可下载底稿都保留这条关系所据的发现与观察。该版的对照页优先展示异议字段，历史版仍可按出具时的规则复算。签收第 18 版规则生成的底稿时，如果原日期核对依赖该版已有异议的签章或协议状态，会要求重审。[R5 接口样本](http://127.0.0.1:8000/api/cases/c52a58afddba4bf180f5ea4b17bb2687/reports/5/comparison/4)

走查位置如 `serial-H05-8-dispute-d05-p1-f8`，对应第二期实付所引协议的异议观察。保存时按工作区、底稿版本、所选程序和观察核验。原页可通过该版的 `fact=d05/p1/f8` 打开。[手机走查实例](interaction-design/verification.md#从验收款走查有异议的签章)

## 设备代用决定与履约日期

规则 `2026.11.28.18` 使用 `inspection-coverage-v5`。有原件支持时，H02、相关 H04 与 H05 的 `substitution_dates` 记录原约定和决定行引用 `condition`、`decision`，批准文件 `unit`、具名方 `issuer`、设备 `original` 与 `replacement`、决定记载日 `stated_on`。被比较的事件为 `event=acceptance|payment`，所据字段为 `date_ref`，其日期为 `event_on`。`days` 等于事件日减记载日，`order` 为 `before|same_day|after`。由核字记录归类的回单用途另有 `designation_refs`，保留原摘录及人工字段两处引用。

`graph.inspection_coverage_sources.pages[].substitution_decision` 保存决定、文件状态与双方签章栏的原行，`decision_fields` 保存合同、终验及回单的相关字段原行。图谱边 `dates_equipment_substitution` 从决定行指向终验或实付日期字段，证据依次为合同前提、决定、日期字段。专家输入保留同组比较和原行。签收复验原件、文字、坐标及读图记录。

本版第二期实付的走查意见可定位到日期结论 `anchor=serial-H05-8-order`、支持它的协议控件 `anchor=serial-H05-8-d05-p1-l11`，或原页 `raw_ref=inspection-line/d05/p1/l11`。服务端校对案件、版次及相应检查项，原始意见存入个人走查清单。[本机 R3 底稿](http://127.0.0.1:8000/workpaper/f90afd53772c43028d74e6f831d1d4e0?rev=3&view=payment-checks&stage=H05-8)

## 设备代用约定、终验附注及补充协议

规则 `2026.11.28.17` 使用 `inspection-coverage-v4`。设备清单比对中，`graph.inspection_coverage_sources.rows[].kind=substitution` 保存提到具体编号的代用原文。与本次材料相联的说明排在 `H02.inspection_coverage.register.rows` 两份清单之后。H02、相关期款及实际付款的 `delivery_register` 共引原行。专家输入和归档页行框沿用 `delivery_register_sources`、`delivery_register_rects`。

状态 `register_substitution` 表示需补核批准或生效依据。`register_prohibited` 表示主合同禁止的代用方向与实收差异吻合，`contract_only`、`receipt_only` 保留两份清单的原始编号。关联到第二期付款的补充协议可使用 `anchor=serial-H05-8-d05-p1-l9` 记录控件意见，或在原页以 `raw_ref=inspection-line/d05/p1/l9` 记录该行。历史版本依当版规则复算。受新增代用依据影响的旧底稿在签收通过前需要重审。[R2 付款和协议原行](http://127.0.0.1:8000/workpaper/8184e581520747078afb38e74edf5f41?rev=2&view=payment-checks&stage=H05-8)

## 设备清单的原行及走查定位

规则 `2026.11.28.16` 的 `policy.inspection_coverage` 为 `inspection-coverage-v3`。专项比对使用 `graph.inspection_coverage_sources.purpose=delivery_register`。H02 的 `inspection_coverage.register.rows` 保存合同约定及终验实收清单的引用。确认错号时，`contract_only` 与 `receipt_only` 分别列出两份原件各自独有的编号。H02 及引用该终验的 H04、H05 在 `delivery_register` 中列出所用的原行。专家收到的行在 `calls.expert.input.delivery_register_sources`，定位矩形在对应页的 `delivery_register_rects`。

在 R3 第二期实付上选中实收清单，走查上下文为 `view=payment-checks&stage=H05-8` 和 `anchor=serial-H05-8-d02-p1-l16`。在验收报告原页反馈时用 `dialog=page-dialog`、文件、页、行及 `raw_ref=inspection-line/d02/p1/l16`。保存时校验该版是否实际引用此项证据。旧版按原规则复算，遗漏相关编号问题的底稿在签收通过前需要重新审计。[R3 第二期实付](http://127.0.0.1:8000/workpaper/59291d68a1c34501a886c1cb063f063e?rev=3&view=payment-checks&stage=H05-8)

## 验收数字原行和走查定位

自规则 `2026.11.28.15` 起，若合同限值、检验依据或实测值的数字内部有歧义间距，`policy.measurement_numbers` 与 `graph.measurement_number_sources.format` 均为 `printed-measurement-spacing-v1`。每个 `rows[]` 项保存材料单元、文件、页、字段、引文及所引观察编号。可定位的原行使用 `measurement-number/d05/p1/l12` 这类编号，页记录的 `measurement_number_rects` 保存行框。只有抄录提供间距时，`origin=transcription` 并保留相应 `readings`。无可靠原行的抄录使用观察编号组成的引用，`line` 为空。

H02 和依赖该项验收的 H04、H05 在 `measurement_numbers` 中引用同一编号，专家输入的 `measurement_number_sources` 保存其内容。针对底稿控件的意见可使用 `view=payment-checks&stage=H05-8` 与 `anchor=number-H05-8-d05-p1-l12`。在原页使用 `dialog=page-dialog` 和对应的 `raw_ref`。保存时校验该版底稿确实引用了所选页行。历史底稿按归档版本复算，旧版有相关歧义时，签收通过前需重审。[第二期实付 R7](http://127.0.0.1:8000/workpaper/9991314d0b1e447493df87bb49849c79?rev=7&view=payment-checks&stage=H05-8)

## 验收与期款共引的签署条款

规则 `2026.11.28.14` 使用 `contract-effect-sources-v9`。原件条款明确共同约束合同和验收文件时，H01 的条款行和相应图谱节点均带 `applies_to=["contract","acceptance"]`。H02 在 `acceptance_signing_requirements` 和 `evidence` 中保存所引的同一编号。专家收到的 `calls.expert.input.contract_signing_requirements` 同时保留文件、页、行、引文和适用范围，具体 H02 保留引用编号。单一主合同的签署约定仍由 H01 及对应期款核查。

产品意见可指向 `view=acceptance-checks` 下的 `form-H02-3-d02-p1-l19`。后端会查该版 H02 是否实际引用此条款。保存原页意见时使用 `raw_ref=contract-signing-form/d02/p1/l19`。中间规则 `2026.11.28.13` 曾将 H02 的引文写入证据列表，却漏存专门的定位清单。归档版本可按原源码复算，受影响的底稿在签收通过前需要重审。[固定版本验收检查](http://127.0.0.1:8000/workpaper/eb8396ed0fe34732935e25645f6ad430?rev=7&view=acceptance-checks)

## 合同另列的签署条件

规则 `2026.11.28.12` 使用 `policy.contract_effect = contract-effect-sources-v8`。H01 的 `effect_review.conditions[]` 在可核原页上记录 `kind=signing_form`。每行包含 `unit`、`doc`、`page`、`line`、`quote`、`facts` 和 `id`。明确同时要求签字和盖章时 `form=joint`，含例外、特定签字人等仍待解释的行使用 `form=review`。模型漏提取某行时，原文取自该版原页，`facts` 可为空。

图节点 `contract-signing-form/d03/p1/l19` 是一个例子。物理页通过 `contract_signing_requirement_source` 指向该节点，`calls.pages[].contract_signing_form_rects` 按行号保存坐标。H01 和实际引用该条款的 H04、H05 在 `evidence` 中列出节点编号。签收和离线校验会从归档原件重现所引页，并核对页文、行框及图谱关系。

固定版入口 `/workpaper/{case}?rev={rev}&view=contract-signing-form` 在合同签署条件处打开底稿。产品走查可绑定 H01 的签署控件、H04/H05 所选期款的控件，或资料原页的 `raw_ref`。保存时核对案件、版本、所引行和期款。企业地址沿用 `/w/{wid}/workpaper/{case}`。[站内走查操作](interaction-design/README.md#在页面上记录走查意见)

## 含端点限值所引的精度说明

规则 `2026.11.28.11` 使用 `policy.payment_quality = acceptance-quality-payment-v4`。合同或验收原页上适用的取整、允差等说明可使含端点限值的 `result` 成为 `reading_required`。相同限值也可产生这项对照。此时 `observed` 保存文件登记的读数，每侧保留原限值和比较符。偏离量仅在能够确定越界时出具。

H02 完整对照引用 `quality_comparison.reading_notes[]`。验收范围、结论等证据不足以构成对照时，`reading_caveats[]` 仅列可定位的说明原行，字段同为 `doc`、`unit`、`page`、`line`、`quote`。两种形式均将原页纳入 `evidence`，并在 `calls.pages[].measurement_note_rects` 留存对应行框。付款侧只有在期款和原件可对应时才出具 `payment_quality.comparison`。[范围待核的 R9](http://127.0.0.1:8000/workpaper/e2c5afe848dc47eeb39188e97abf54b5?rev=9&view=acceptance-limits)

固定版次的走查意见可保存测量说明控件及 `measurement-note/<doc>/p<page>/l<line>`。签收通过与独立复核通过都会核验当前原件及引文位置。旧版按归档的方法复算，签收时会另查是否漏列适用的精度说明。业务退回沿用原有签收接口，界面上的「起草补件意见」只在当前可验收的底稿上打开可编辑的草稿。[R8 第二期补件依据](http://127.0.0.1:8000/workpaper/57abf85981374ed39f5cd9cae5175f2c?rev=8&view=payment-checks&stage=H05-8)

## 严格限值与读数精度

规则 `2026.11.28.10` 出具 `policy.payment_quality = acceptance-quality-payment-v3`。H02 的 `quality_comparison.limits` 分别保留合同和验收单的比较符、数值、单位和结果。H04/H05 引用本期验收比较时使用 `payment_quality.comparison`。

| 每侧的 `result` | 含义 |
| --- | --- |
| `within` | 实测满足该侧限值，包括恰好等于含端点的界限。 |
| `excluded_boundary` | 实测恰好等于严格上限或下限。 |
| `outside` | 实测确实越界，`outside_by` 给出正数十进制偏离量。 |
| `incomparable` | 指标或单位无法对应。 |
| `reading_required` | 原页有相关读数精度说明，需核对原始记录和判定口径。 |

比较所引的 `reading_notes[]` 保存 `doc`、`unit`、`page`、`line`、`quote`。`unit` 指文件在图中的归属，物理单位在 `observed.unit` 和相应限值中。主读页记录的 `calls.pages[].measurement_note_rects` 用十进制行号字符串作键，保存原页上的归一化行框。复算核对原行、页图摘要、主读与复读调用及归档的规则源码。旧版继续用出具时的程序复算。签收发现旧版漏列适用的限值差异或精度说明时，返回 HTTP 409 并要求重审。

走查接口接受固定版次下的控件锚点，例如 `limits-H02-3-reading-d05-p1-l15`。从原件写意见时使用 `raw_ref = measurement-note/d05/p1/l15`，需与该版本引用的文件、页、行一致。[R8 验收底稿](http://127.0.0.1:8000/workpaper/801a3b8b9ddb4c20ad477d377ed473b9?rev=8&view=acceptance-limits)

## 合同与验收单的实测对照

规则 `2026.11.28.9` 使用 `policy.payment_quality = acceptance-quality-payment-v2`。不同限值的 H02 在 `quality_comparison` 保存实测的 `observed`、两侧的 `limits.contract` 与 `limits.inspection`，以及所据原件、字段、证据编号。每侧的 `result` 为 `within`、`outside` 或 `incomparable`。仅超限侧保存正的十进制字符串 `outside_by`。图关系 `measured_against_inspection_limits` 连接实测原行与验收发现。归属明确的终验款 H04/H05 在 `payment_quality.comparison` 反映同一对照。同标同单位的既有超限记录沿用 `payment_quality.measure`。

固定版次的 `/workpaper/<case_id>?rev=<rev>&view=acceptance-limits` 打开验收对照。走查意见使用 `params.view = acceptance-limits` 和 `limits-H02-序号-字段`，保存时核验该版 H02 所引的字段。期款侧沿用已有的 `quality-H05-序号-字段`。签收和独立复核重验引用的原件、页文和位置。含有可从原件重现的双限值差异时，旧版 v1 会要求重审。[接口样例底稿](http://127.0.0.1:8000/workpaper/420d42bf7d1240de9045e24def29a20a?rev=8&view=acceptance-limits)

## 两人会签的具名差异

规则 `2026.11.28.8` 使用 `policy.inspection_use = cited-inspection-payment-use-v9`。在第二期等可归属的验收款 H05 中，`inspection_use.approval.names.state = joint_difference` 表示两份各列两人的明确名单只有一人相符。`missing_names` 保留约定中未在审批栏出现的人，`other_names` 保留审批栏另列的人。`compares_approval_names` 从合同签批条款指向该审批单的具名原行。

涉及本期签批人变更时，`approval_change` 保存两份名单、审批单所列人员、日期和来源。按纸面日期对应的会签名单只有一人相符时，`printed_difference` 为 true，同时保存 `missing_names` 和 `other_names`。对应图边从该侧的原合同条款或补充协议条款指向审批单具名行。审批与最后所列盖章日为同日且没有先后依据时，`state` 为 `same_day`，保留待核。旧版沿用其归档方法复算，签收前会检查新增的具名差异。[R9 补充协议原行](http://127.0.0.1:8000/workpaper/aab36e9a94034a58944d22c05d0b9ed1?rev=9&view=payment-checks&stage=H05-8)

## 付款安排待核与回单引用

自规则 `2026.11.28.7` 起，`policy.retest_reference` 与 `graph.retest_reference_sources.format` 为 `reinspection-receipt-reference-v2`。当可逐项清点合同原页时，`graph.retest_reference_sources.schedule_page` 标记对应的页节点。H05 核实回单引用且 H03 存在可从原件复算的分期差异时，`retest_reference.schedule_review` 保存以下字段。

| 字段 | 来源及含义 |
| --- | --- |
| `declared`、`listed` | 合同总述明列的总期数、正文按序列出的期数，均为整数。 |
| `share_total` | 逐条相加的百分比，用十进制字符串表示，例如 `"90"`。 |
| `header`、`clauses` | 总述引用及按印刷顺序排列的逐期引用。可用图中事实或已定位的总述原行查回页码和行框。 |

H05 的 `retest_reference.state` 表示回单引用指向，H03 的状态表示分期是否完整。在示例 R6 中，走查接口接受控件锚点 `retest-H05-8-schedule`，并核对固定版次 H03 和 H05 的共同引文。向缺少该控件的 R5 提交同一定位会返回 HTTP 404。旧版证据包按 v1 回放，若当前程序查出旧版漏列的付款风险，须重审后方可签收通过。[R6 回单及合同依据](http://127.0.0.1:8000/workpaper/7aa5e0f3f63340b290e64bdc84d61676?rev=6&view=payment-checks&stage=H05-8)

## 合同分期总述与走查定位

规则 `2026.11.28.5` 起，符合条件的底稿包含 `policy.installment_count` 和 `graph.installment_count_sources.format`，取值均为 `printed-installment-count-v1`。行记录含 `count`、完整引文 `quote`、模型事实 `model_ref` 及其原摘录 `model_quote`，并固定原件、物理页行、行框、原件摘要及页图摘要。图谱中的 `locates_installment_count` 关系连接原页和完整行。引用该行的 H03、分期 H04/H05/H06 发现带有 `installment_count`。

打开固定版的 `view=payment-checks` 时，`stage` 可指定本案的 H03、H04、H05 或 H06 检查项。走查接口接受分期按钮锚点（如 `installment-count-H03-4`）或原页定位（如 `raw_ref=installment-count/d04/p1/l15`）。保存时校验案件、版次和实际引用的页行。规则 `2026.11.28.6` 同时在签收事务中核对回单所引初验、整改与复验事实的行框。发生变化时返回 HTTP 409。[本机固定底稿](http://127.0.0.1:8000/workpaper/744d182cfd7f46a49d3e5bb8da0e2685?rev=11&view=payment-checks&stage=H03-4)

## 付款签批名单变更

`cited-inspection-payment-use-v7` 起，`graph.inspection_use_sources.approver_changes` 保存补充协议的原始字段、页行、行框及事实引用。H04 或 H05 有 `approval_change` 时，`pending` 表示条款范围待核，`terms` 表示两份名单已定位。`before`、`same_day`、`after` 分别表示审批单日期早于、等于或晚于双方盖章栏所记的较晚日期。`days_from_seals` 为审批日期减去较晚的纸面日期。`printed_difference` 只比较证据指向的具名栏，`execution` 可追到相应 PDF 的签署检查。

v8 在 H02 和 H03 的 `approval_change_scope` 中另附 `scope_ref`、`clause_ref` 和 `execution`，可查明为何该协议只影响某期的签批名单。`dates_approval_change` 关系从补充协议变更后的约定连到对应审批单的日期。`retest_reference.timing_notes` 或 `payment_acceptance.timing_notes` 把回单上的银行时刻另连回其证据行。历史底稿按签发方法回放。

例如走查 API 可记录控件 `approver-change-H05-8-approval-change-d08-p1-l10` 或原页 `raw_ref=approval-change/d08/p1/l16`。服务端校验所选版次、发现、证据引用及原页行框。[本机 R10 第二期付款](http://127.0.0.1:8000/workpaper/aaf9593f62cc43f587eaedec9a22a2f4?rev=10&view=payment-checks&stage=H05-8)

## 逐期具名签批及原件定位

`cited-inspection-payment-use-v5` 起，`graph.inspection_use_sources.approver_terms` 保存合同签批条款和可能修饰该条款的原行。H04、H05 的 `stage_approvers` 引用本期适用的合同原行。合同条款和独立付款审批单可以交叉核对时，H05 的 `inspection_use.approval.names` 记录 `rows`、`signed_by`、`state`，并按已有证据附上 `contract_fields`、`required` 和 `listed`。两张纸面名单可以逐人比对时，图谱边 `compares_approval_names` 连接合同条款与审批单具名栏。

状态 `listed`、`partial`、`different` 分别表示所列姓名相符、缺少共同签批人、两组姓名没有交集。`missing` 表示具名依据待补，`other_stage` 表示合同条款属于其他期款，`scope` 表示版本或适用范围仍需核对。从规则 `2026.11.28.2` 的 v6 起，原件上的「指定人」等占位文字会保留其 `signed_by` 行号，`listed` 为空数组。明确拒付或实际扣款早于签发的风险可以独立出现。历史报告保留出具时的判断。

走查控件例如 `contract-approver-H05-8-d04-p1-l19`，原页引用例如 `contract-approver/d04/p1/l19`。从合同第 19 行和审批单第 12 行分别记意见，可回到各自版次、原件及行框。[本机 R8 付款检查](http://127.0.0.1:8000/workpaper/da4fe9403e1b4a4b97ea05376be11975?rev=8&view=payment-checks&stage=H05-8)

## 审批和实际扣款的同日时序

规则 `2026.11.27.24` 出具的 `cited-inspection-payment-use-v4` 底稿在 `graph.inspection_use_sources.bank_clocks` 归档回单时刻原行。在需要比较的 H05 发现中，`inspection_use.approval.clock` 含 `signed`、`debit`、`rows` 及 `state`。原行编号可分别追到付款审批单及银行回单。能够计算区间时还包含 `signed_at`、`debited_at` 和 `zone`，并产生 `compares_debit_time` 关系。

`debit_first` 为先扣款风险。`approval_first`、`overlap`、`other_event`、`zone`、`conflict` 和 `missing` 均保留人工核对。`retest_reference.timing_notes` 将回单印刷的时刻附注对应到该时刻原行，供复核所引验收单号的范围。历史证据包使用各自的规则重算。

走查意见可引用付款检查控件 `payment-clock-H05-8-d05-p1-l11`，或原页上的 `raw_ref=payment-clock/d05/p1/l11`。服务端按案件及版次核对该笔实付实际引用的原行，原页定位须有归档行框。

## 同一原行的两条主体观察

底稿的 `policy.party_readings` 与 `graph.reviewed_party_lines.format` 均为 `reviewed-party-line-v1` 时，`rows` 保存 `model_ref`、`added_ref`、各自引文、页行、行框及原件和页图摘要。`pending` 表示人工补录已有原行、模型读数还待核。`same_line` 表示两条观察都经过相应的核图操作并指向相同原行。`compares_party_readings` 和 `shares_party_line` 分别表示这两个状态。`findings[].party_readings` 列出该发现实际引用的原行。

核字使用现有的字段更正接口，提交目标观察、底稿版次、核图人、原文和说明。底稿按新版本出具。以 `party-reading-d06-p1-f3` 点选核字控件写走查意见时，服务端校验该版的 `params.fact`、文件、页、行和归档行框。首次保存、重复提交和跨工作区访问沿用走查意见接口的行为。

## 实付回单所引的初验与复验

从规则 `2026.11.27.18` 起，`policy.retest_reference` 标记 `reinspection-receipt-reference-v1`，`graph.retest_reference_sources.rows` 保留原件单元、页、物理行、原话和对应的字段编号。符合范围的 H05 发现内含 `retest_reference`。其中 `state` 可为 `original`、`final`、`unlocated` 或 `unresolved`，分别表示回单指向初验、指向复验、与两张已核单号均不符、证据尚待核对。

成功对应复验时，`days_from_final` 表示回单付款日减去复验单所列日的自然日数。图谱边 `receipt_names_inspection` 只在回单引用号与初验或复验的本号逐字相符时出现。边的起点和终点均引用原行字段。该检查自身的 `status`、整项 H05 的状态及整案结论分开留存。走查意见用 `retest-H05-8-citation` 等控件编号固定到当时的底稿版次和检查项。[本机 R7 回单原件入口](http://127.0.0.1:8000/workpaper/e4cc7a317fe34db4a3df9acc0a165b99?rev=7&view=payment-checks&stage=H05-8)

## 验收质量与本期付款

规则 `2026.11.27.17` 在底稿 `policy.payment_quality` 记录 `acceptance-quality-payment-v1`。图谱 `payment_quality_sources.rows` 留存原件单元、物理页行、标签、原话及该行对应的字段编号。匹配成功的 H04/H05 含 `payment_quality`。其 `fields` 引用本期条款、合同限值、终验范围、结论、检验依据、实测及可定位的日期。`measure` 中数值和超限差额均为十进制字符串，`operator` 与 `unit` 随合同原文。

H05 还列有对应的成功回单、款项用途、交易状态及日期字段。`payment.days` 等于 `payment.paid_on` 减去 `accepted_on` 的自然日数。边 `acceptance_reading_for_payment` 从实测字段指向该项发现，其 `evidence` 与发现内部的依据清单相同。缺少唯一终验日时，H04 仍可记录原文支持的质量缺陷。`/reports/<rev>/comparison/<prior>` 的相应一侧可直接打开该版本的质量对照。[两版第二期实付的核对](http://127.0.0.1:8000/workpaper/64cd9e64345841bab358728a6730f3d8?rev=8&view=revision-comparison&prior=7&entry=new-H05-8)

## 产品走查意见

付款费用行从质检卡打开的发票原文使用固定版底稿链接。链接携带 `rev`、`payrow`、`expense`、`walkdoc`、`walkpage`、`walkline` 和 `walkraw`。例如 `expense=payment/expense/1/2` 表示第一收款行的第二项费用，`walkraw=expense-item/d01/p1/l9` 表示第一份文件物理页 1 的第 9 行。从具体质检规则进入时还携带 `expense_rule`。走查记录使用同一组归属和原文位置，提交时复查该费用引用的行、原件和页图 SHA-256。核验失败返回 409，未被该费用引用的原行返回 404。

走查记录返回 `status` 和按写入顺序排列的 `replies`。状态为 `open`（待处理）、`needs_info`（待补充）或 `done`（已完成）。每条回复包含 `id`、`created`、`speaker`、`text` 和这次回复后的 `status`。历史意见初始为待处理。

原作者向 `POST /api/walkthrough/{意见编号}/replies` 提交 `{"id":"<32位小写十六进制编号>","text":"补充信息"}`。企业入口使用 `/api/w/{企业编号}/walkthrough/{意见编号}/replies` 并携带现有 CSRF 凭据。补充以 `reviewer` 身份追加，状态回到待处理。新写入返回 201，相同编号和内容重试返回 200，冲突返回 409。响应中的 `note` 包含原文、原位置和全部往来。

开发代理核验修改后，从该实例的数据目录登记实际处理说明。运行 `server/.venv/bin/python server/reply_walkthrough.py "$note_id" done "已核对的修改说明" --seen 0` 可回复此前没有往来的本机意见。企业意见另传 `--workspace` 和 `--author`，数据目录沿用 `AUDIT_DATA_DIR`。需要反馈人补充时选择 `needs_info` 并写明所需信息。如果已读回复数与现状不一致，命令会保留新补充，提示重新阅读。浏览器侧的公开页意见与补充沿用当前浏览器存储。[处理命令](../server/reply_walkthrough.py)

在分期条件或实付检查中点选签约授权日期，`context.params` 固定为 `{"view":"payment-checks","stage":"H05-8"}` 这样的检查位置，`context.anchor` 例如 `mandate-date-H05-8-buyer-granted_on-d01-p1-l11`。新建意见时，服务端核对该版签约与期款两项发现、专家输入、两张原件的日期、页图摘要、独立读取记录和原行位置。位置与检查项冲突返回 400，该版没有引用所选日期返回 404。[本机第二期实付](http://127.0.0.1:8000/workpaper/492beb22cb764562a9a1464cea1658ac?rev=5&view=payment-checks&stage=H05-8)

从原件保存字段意见时，`context.params.fact` 必须属于指定案件的 `rev`。一并提交的文件、页码和印刷行须与该版记录一致。单独核对的主体原行按该版模型字段和核字行的对应关系校验。照片没有印刷行号时可按字段定到原页。已存意见按原编号和内容重试仍返回原记录。

独立付款审批单上的控件可用 `payment-approval-H05-8-d07-p1-l10` 定位。原件意见的 `raw_ref` 如 `payment-approval/d07/p1/l10`。保存时核对指定版次的付款发现、引用原行和归档行框。浏览器可以据此重开同版的审批单第 10 行。[水印案例 R7](http://127.0.0.1:8000/workpaper/7fd2600efdb14666834148f59684cf51?rev=7&view=payment-checks&stage=H05-8)

对付款用途附注点选意见时，控件 `anchor` 形如 `inspection-use-H05-8-d01-p1-l21`。在 PDF 原页上填写时，`context.raw_ref` 形如 `inspection-use/d01/p1/l21`，须与同一底稿版本的文档、页、行及付款发现相符，并具有该版归档的行框。旧版没有这行用途依据时，写入会返回 404。[试用复验单第 21 行](http://127.0.0.1:8000/workpaper/66fa88c60aed4799a64ab73c0eb92495?rev=11&view=payment-checks&stage=H05-8)

在验收款质量对照里提意见时，固定链接沿用 `view=payment-checks&stage=H05-8`。走查上下文保留 `case_id`、`rev`、检查项及控件 `anchor`，如 `quality-H05-8-measured_result`。服务器按工作区、账号和所选版本检查该发现及字段。复制的清单含现场链接、文件名和页行。[点选验收款原行](interaction-design/README.md#在页面上记录走查意见)

本机服务的 `GET /api/walkthrough` 返回 `{"notes":[...]}`，按保存时间倒序排列。每条含 `id`、UTC 时间 `created`、意见 `text` 和页面定位 `context`。工作台可带 `queue=processing/pending_review/returned/approved`。资料处理面板使用 `dialog=checkpoint-dialog` 和所选控件的 `anchor`。在同一台机器上工作的 Codex 可直接读取这一清单。[本机走查清单](http://127.0.0.1:8000/api/walkthrough)

在台账保存的意见可带 `sort`、`dir`、`time`、`from`、`to`、`q`、`title`、`profile`、`verdict` 和页码 `ledger_page`。任务速览另存 `screen=desk`、`dialog=case-preview` 和 `case_id`。打开定位链接时重新校验当前账号能访问的任务。

业务人员在独立提单页记录意见时，`context.screen` 为 `apply`，`intake` 记录所选付款核对范围。回访链接恢复该企业、范围及所选控件。

向同一地址 POST JSON 可保存意见。`id` 为前端生成的 32 位小写十六进制编号，`text` 为 1 至 2000 字。定位字段按页面校验，底稿记录关联案件、版次、原页等编号。首次写入返回 201，重试相同内容返回已有记录及 200，同一编号提交不同内容返回 409。走查记录与审计签收、原件和底稿版本分别存储。

原图意见的 `context` 指定 `screen=case`、`case_id`、`rev`、`dialog=page-dialog`、`doc`、`page` 和 `page_point`。`page_point` 含 `x`、`y` 两个 0 至 10000 的整数，以及 64 位小写十六进制的 `page_sha256`。坐标从归档页图左上角起算，右下角为 (10000, 10000)，与显示缩放和旋转无关。服务器按版次比对图谱页面节点和页图登记的摘要。位置格式有误或同时指定控件、原行、业务定位参数时返回 400，找不到该版页时返回 404，摘要不符返回 409。

返回链接用 `rev`、`walkdoc`、`walkpage` 和 `walkpoint=x.y.page_sha256` 定位。阅读器载入对应版本的页图后显示标记。清单导出包含意见和这个链接，链接沿用所在工作区的访问权限。[扫描合同第 2 页的固定位置](http://127.0.0.1:8000/app#case/30025f7db2dd44b195724079387031cd?rev=5&walktab=evidence&walkdoc=d01&walkpage=2&walkpoint=6342.2203.2c270bf7c0f1633ddb9a85f684aa7fa4074c9f878ffa6459abfef61ff6a60f5f)

企业工作区使用 `/api/w/<wid>/walkthrough`，沿用成员身份和写入时的 CSRF 校验，清单仅列出当前账号在该企业内的记录。企业实例的公开页使用浏览器存储。[服务端实现](../server/walkthrough.py)

## 实付发现中的验收单用途

规则 `2026.11.27.21` 使用 `cited-inspection-payment-use-v3`。独立审批材料的原行保存在 `graph.inspection_use_sources.approvals[].rows`。已对应到本期和回单时，`finding.inspection_use.approval` 提供原审批要求 `request`、所需岗位 `required`、候选文件 `documents` 及原行 `rows`。能逐项对应的单据另有 `fields`、`bank_fields`、`listed_on` 和 `paid_on`。图关系 `compares_payment_approval` 保存复验附注、回单引用及审批单打印行的编号，表示实际作过的比较。[核对范围及人工复核条件](audit-method.md#复验附注要求另行审批)

现行方法 `policy.inspection_use` 标记为 `cited-inspection-payment-use-v2`，早期底稿保留各自的 v1 判断。H05 的 `inspection_use` 给出回单、所引完整单号、单号来源、用途附注及逐项证据。状态 `ban` 表示原文明示禁止该用途，`approval` 和 `conditional` 分别表示另行审批及签批条件待核。`other_document`、`other_stage` 标出另一份原件或另一期款的说明。`unclear` 提示核对存在歧义的原文。整笔实付沿用该发现里最高的风险等级。

原行节点在 `graph.inspection_use_sources.rows`，按文档、物理页和行号标识。页图与原行通过 `inspection_use_source` 关联。附注来自回单所引单据且适用于该期款时，`cites_inspection_use` 将回单引用栏指向相应附注。调用记录按页保留 `inspection_use_rects` 供复验和阅读器定位。版本对照两侧的 `inspection_use` 标志分别控制该版的原件入口。[归档验证](../server/inspection_use.py)

## 董事会审批单的决定与签发版本

合同明确以董事会批准为生效条件时，H01 的 `effect_review.board_decision` 可含 `state`、`linked`、`records`、`fields` 和 `evidence`。`linked` 表示审批单原行的合同编号、双方和机构已与送审合同对应。审批结果、批准人身份和议决权限仍按各自的证据评估。`fields` 按字段引用实际原页，含可定位的 `effect_clause`、`approval_result` 等。字段缺失时，客户端可从资料入口查看整页。

程序由 `policy.board_decision = board-decision-execution-v1` 标记。`graph.board_pdf_sources.records` 给出 PDF 签署范围、签名状态、文件与页图摘要。`graph.board_original_sources` 保存 Word 或影像资料及可定位的原批注。同一期款 H04 或实付 H05 若引用该凭证，可沿图边 `supports_result` 查询引用方向及依据。归档验证会重新读取提交原件，核对版本、批注和图关系。[原件核验程序](../server/board_execution.py)

固定链接采用 `/workpaper/<case_id>?rev=<rev>&view=board-decision&filing=<unit>&part=<tab>`。`part` 可选 `decision`、`signing` 或 `payments`。`filing` 指已出具底稿的资料单元。保存走查意见时校验案件、版次、访问范围及 H01 引用的单据，意见可另带所点选控件的 `anchor`。该版未附单据时，可对整个视图记录意见。两版履约对照每条记录的 `earlier.board_decision` 与 `later.board_decision` 分别指示该侧的 H01 是否附有这项凭证。[实际固定链接](http://127.0.0.1:8000/workpaper/fe94943d9e304d729d783bc373d35342?rev=5&view=board-decision&filing=d01&part=signing)

## 两版履约发现对照

`GET /api/cases/<case_id>/reports/<rev>/comparison/<prior>` 读取同一案件的两份已出具底稿，要求 `0 < prior < rev`。在企业模式使用 `/api/w/<wid>/cases/…`。读取沿用审计权限，未登录、员工权限、跨企业案件分别返回 401、403、404。版本顺序错误返回 400，查无版本返回 404，底稿摘要与归档内容不符返回 409。[接口实现](../server/main.py)

响应格式为 `contract-revision-comparison-v1`。`earlier` 和 `later` 各含版次、出具时间、规则版本、底稿 SHA-256 和当版建议。`rows` 只比较合同履约程序 H01 至 H07。签署与付款安排按所据合同对应，验收还核对验收、复验资料及合并件内的物理页。分期期次使用合同条款原行，实付另核回单，质保工单另核期满确认单与工单。两边各有唯一归属才能形成一对。仅有同号线索、材料归属不明或存在多项候选时，各条发现分别留在所属版次。[对应关系与字段](../server/report_comparison.py)

每行保留两版已有的状态、发现原文和核对依据。`changes` 列出状态 `status`、发现原文 `detail`、核对依据 `basis`、可定位引文字段 `citations`、其余程序记录 `records` 的差异。每侧的 `sources` 预览最多 3 个字段，包含当版字段编号、取值、引文、转录状态、文件、物理页、原行号与原文，`source_count` 为可定位字段总数。完整记录可通过该版底稿接口读取。对照请求只读。

设备代用涉及验收或付款时，行内的 `earlier` 或 `later` 可带 `approval_dates`。`sources.condition`、`sources.decision`、`sources.event` 分别指向当版所引的事先批准条款、代用决定和业务日期。前两项按原行编号定位，后一项按终验日或实付日的事实编号定位。每项均给出文件名、物理页、行号和原文。`recorded` 表示当版归档中已有这项日期核对。两版所引文件和页图摘要、原行、文字及行框均相同，且至少一版留有日期核对时，行上才有 `shared_approval_lines.recorded_in`，取值为记录该程序的侧名列表。[水印验收款对照](http://127.0.0.1:8000/workpaper/f90afd53772c43028d74e6f831d1d4e0?rev=3&view=revision-comparison&prior=2&entry=new-H05-8)

固定入口为 `/workpaper/<case_id>?rev=<rev>&view=revision-comparison&prior=<prior>`，企业模式在前面加 `/w/<wid>`。可加 `entry` 精确到一项，值为 `new-` 或 `old-` 加该侧已出具的发现编号。保存走查意见时 `context.rev` 指后版，`context.params` 保留视图、前版及所选项，`context.anchor` 可进一步标到前版或后版的一条原件链接。[水印案固定位置](http://127.0.0.1:8000/workpaper/fd51542fc29c401196842a0a207f1e8b?rev=6&view=revision-comparison&prior=5&entry=new-H05-8)

例如 `revision-new-H05-8-earlier-date-decision` 指向这笔实付在前版引用的协议决定。结尾可为 `condition`、`decision`、`event` 或 `check`。保存时服务端核对所选发现、版次和该侧归档依据。`check` 只接受当版实际记录过的日期核对。[走查记录校验](../server/walkthrough.py)

## 质保金两单所列日期

规则 `2026.11.27.14` 在 `policy.warranty_dates` 声明 `warranty-written-dates-v1`。`graph.warranty_date_sources.pages` 列出银行回单单元的物理页与原生文字层状态，`lines` 保存相关日期原行，包括模型漏录的候选行。期满单的原行取自 `graph.warranty_sources.lines`。

有原件签署凭证时，`warranty_check.certificate.date` 为可核对的读数或 `null`。读数给出字段 `ref`、原件 `doc`、业务单元 `unit`、页行 `page/line`、保留排版的 `literal`、日历日期 `iso`、文件和页图摘要 `original_sha256/page_sha256`。题名重复归类时另含 `heading_refs`。书面日期记入 `stated_on`，实际签发仍待认定时 `confirmed_on` 为 `null`。

归属于同一期的 H05 可含 `warranty_payment.comparison`。有效时包含确认单字段 `stated_ref`、回单读数 `bank`、有符号日差 `days` 和所据节点 `evidence`。图边 `warranty_payment_dates` 从确认单字段指向该回单日期字段，以相同的依据关联合同期次、确认单原件、回单双方、用途和状态。两侧不能同时定位时该值为 `null`。走查此处的意见沿用 `view=warranty-certificate`，`stage` 记所选回单的 H05 编号。[R6 两张单据原行](http://127.0.0.1:8000/workpaper/fd51542fc29c401196842a0a207f1e8b?rev=6&view=warranty-certificate&stage=H05-8)

## 质保期满确认单的签署凭证

规则 `2026.11.27.13` 在 `policy.warranty_execution` 声明 `warranty-certificate-execution-v1`。图谱在 `warranty_pdf_sources.records` 保存 PDF 签署版本、签名范围、文件和页图摘要，在 `warranty_original_sources` 保存 Word 或影像原件。Word 的 `documents[].notes` 保留批注及可定位的原页选区。归档验证重新读取所据文件并核对图关系。

质保金期次的 H04 与匹配该期的 H05 在 `warranty_check.certificate` 记录凭证编号 `records`、版本状态 `state`、业务归属 `linked` 和 `evidence`。单一归属可核的确认单原行日期进入 `stated_on`，实际签发待核时 `confirmed_on` 为 `null`。影像与归属待核的单据可检查文件本身。既有 H07 的 `warranty_difference.confirmed_on` 记录两份书面记载对照时所引的确认单日期，新底稿可用同一期 `warranty_check.stated_on` 和原行核对它。工单状态 `stated_closed` 表示单上列有早于该日期的关闭记录，签批待核。

固定链接使用 `/workpaper/<case_id>?rev=<rev>&view=warranty-certificate&stage=<finding_id>`。可从该期的 H04 或对应 H05 进入，走查意见另存选中的控件或批注位置。[Word 原批注 R5](http://127.0.0.1:8000/workpaper/bd4e587110604a81b0a0cb4a028323ab?rev=5&view=warranty-certificate&stage=H04-7)

## 付款放行单的签署凭证

从规则 `2026.11.27.12` 起，`policy.release_comparison` 为 `payment-release-comparison-v1`。图谱出现多份放行单时也带此标记。H04 与归属于同一期的 H05 可包含 `payment_opinion.release.instruments`，每项记录原件单元 `unit`、决定 `stance`、期次 `phase`、与本次暂缓的关系 `binding`、所引验收号 `receipt_ref` 及单上日期 `signed_on` 和 `date_ref`。原行取自同一单元的 `sources`。两份归属明确的文字决定相反时，`state` 为 `decision_conflict`，其余多件待核为 `multiple_pending`。两者在实付检查上的 `timing` 均为 `unknown`。

在固定底稿的 `view=payment-release` 与 `stage` 之外，可用 `instrument` 指向本版检查引用的一张单或合册页。走查意见的位置参数也可携带同一单元编号。[直达第二张单](http://127.0.0.1:8000/workpaper/42a2fd1a46f34d88af80e8c9634a244e?rev=8&view=payment-release&stage=H04-6&instrument=d06)

规则 `2026.11.27.11` 的 `policy.release_execution` 为 `payment-release-execution-v1`。PDF 凭证在 `graph.release_pdf_sources.records`，Word 和图像凭证在 `graph.release_original_sources.records`，Word 审阅记录在同一对象的 `documents`。每个凭证绑定提交文件摘要、单元、物理页和签认字段。发现经 `supports_result` 引用凭证，Word 批注另有指向原页的关系。[生成与核验](../server/release_execution.py)

H04 期款和能归属该期的 H05 回单在 `payment_opinion.release.signature_records` 列出凭证编号。`signature_pending` 表示所引单号及列名已对上，实际签署待核。`scope_pending` 表示暂缓意见与授权条款都点名该期，所附放行单的归属仍待核。签认姓名和原单号冲突沿用 `signer_mismatch`、`reference_mismatch`。`signature_mismatch` 单独记录 PDF 签名与已签内容的校验冲突。[期款和回单规则](../server/payment_releases.py)

回单的 `written_timing` 用 `before`、`same_day`、`after`、`unknown` 表示付款日相对于单上所列签字日的位置。`timing` 在签署未核实期间为 `unknown`。旧版底稿可按签发程序复算。签收前如发现旧版以 `matched` 认定已签放行，接口返回 409 并提示重新审计。[离线核验](../server/verify.py) · [签收事务](../server/storage.py)

从固定入口 `/workpaper/{case}?rev={revision}&view=payment-release&stage={finding}` 可直达 H04 的签署版本或 H05 的付款时点。企业入口沿用 `/w/{workspace}/workpaper/{case}`，案件访问权限随工作区校验。[固定底稿示例](http://127.0.0.1:8000/workpaper/2bf163a2b272462d9e535e6f1d3e25fe?rev=9&view=payment-release&stage=H05-8)

## Word 与影像验收单的签认凭证

自规则 `2026.11.27.10` 起，`policy.acceptance_originals` 记录 `acceptance-original-execution-v1`。`graph.acceptance_original_sources.records` 为每个验收或复验单元保存文件摘要、物理页及其摘要、签认字段、审阅来源、批注编号和未定位批注数。Word 审阅记录位于 `graph.acceptance_word_reviews.documents`，两项程序引用同一份原始批注及正文选区。[签认凭证](../server/acceptance_originals.py) · [Word 原生批注](../server/acceptance_comments.py)

`H02.acceptance_originals` 保存本项所据的验收凭证，每个相关付款检查在各自的 `evidence` 中引用凭证，图谱保留指向该发现的 `supports_result` 边。用 `/workpaper/{case}?rev={rev}&view=acceptance-checks&acceptance={unit}` 打开固定版底稿。合册支持该版实际归属的单元，如 `unit/d02/p3`。重复定位参数返回 400。历史版或无关单元显示该版未收录，证据包仍可按原签发版本验证。[五案演练](acceptance.md#验收签认数量签收与整改复验)

## Word 与影像补充协议的签署凭证

规则 `2026.11.27.09` 在 `policy.addendum_originals` 写入 `addendum-original-execution-v1`。报告的 `graph.addendum_original_sources.records` 按协议单元列出 `id`、`unit`、`doc`、原件 SHA-256、物理页清单、签章字段及审阅来源。状态 `word_text` 表示所检查页仅见排印文字，`word_visual` 表示页中有图形或需核对的版面，`word_review` 表示存在批注、修订或审阅范围待核，`photo` 表示上传的影像。其他待核原件使用 `review`。

`documents` 保存 Word 原包的审阅覆盖范围、正文及批注部件摘要、批注文字和选区。能唯一对应的批注另存 `location`。数量 `unplaced` 记录合册中所属单元尚待核实的批注。验收变更及付款变更在 `quality_change.original_execution`、`payment_change.original_execution` 引用实际协议单元的记录，程序所据的页、字段和批注保留在该项 `evidence` 中。[签署依据程序](../server/addendum_originals.py)

`/workpaper/<case_id>?rev=N&view=addendum-signing&agreement=d04` 可直接定位该版证据面板。企业工作区使用 `/w/<wid>/workpaper/<case_id>` 及相同查询参数。历史版复用其实际引用，只有当前可复核版本提供起草补件入口。[带批注的固定版](http://127.0.0.1:8000/workpaper/28dbf5e427094fc59f84a32eb13c0fd5?rev=5&view=addendum-signing&agreement=d04)

## 补充协议 PDF 的签署凭证

`policy.addendum_pdf` 使用 `pdf-addendum-execution-v1`。`graph.addendum_pdf_sources.records` 按补充协议单元记录物理文件、原件摘要、所属页、签章字段及嵌入式签名记录。可以从 `addendum_pdf_source` 找到该单元的签署检查节点。签署状态沿用 PDF 检查的六个值，即 `typeset`、`visual`、`current`、`earlier`、`mismatch`、`review`。

受影响的 `quality_change.execution` 和 `payment_change.execution` 列出检查节点 ID。`evidence` 保留原件、页和两方签章字段，可通过所选版的支持关系检查由哪份协议引起待核。验收标准和数量变更使用 `state=pending`，付款前提使用 `applies=pending`，已核清的收票变更范围可独立保留。数字签名与已签内容校验不符时，直接依赖该协议的检查列出风险。仅有文字或图像时保留补证。签收及离线验包从归档原件重做文件签署检查。

底稿入口为 `/workpaper/<case_id>?rev=<rev>&view=addendum-signing`。可附 `agreement=d05` 指定整份资料，或附 `agreement=unit%2Fd02%2Fp3` 指定合册内第 3 页。企业入口在路径前加 `/w/<workspace_id>`。来源必须能从本版检查程序、发现、签署记录及实页回执连回同一份归档原件。有效的单元编号在本版没有凭证时，界面显示缺项。[固定底稿示例](http://127.0.0.1:8000/workpaper/8c2a157237cf4712856f64225466ee2c?rev=10&view=addendum-signing&agreement=d04)

## Word 与影像委托书

从规则 `2026.11.27.04` 起，`policy.mandate_originals` 和 `graph.mandate_original_sources.format` 为 `mandate-original-execution-v1`。每条 `records[]` 绑定委托单元 `unit`、物理文件 `doc`、原件 SHA-256、相关页 `pages` 和签章观察 `fields`。状态 `word_text` 指打印页仅见排印文字，`word_visual` 指含图形等版面元素，`word_review` 指批注、修订或审阅范围待核，`photo` 指影像原件，`review` 指其他待核情况。

`review` 指向这份 Word 的审阅记录，`notes` 列本单元可归属的批注，`unplaced` 为合订件中归属待核的批注数。原生批注正文、来源部件及可定位选区见 `documents[]`。影像通常没有文字层行号，物理页与字段仍可单独引用。

H01 的 `delegations[].mandate_originals` 列出本侧凭证。用 `mandate_original_source` 可从单元追到凭证，用 `mandate_original_comment` 可从凭证追到归属该单元的批注。依赖该凭证的 H04、H05 通过 `supports_result` 引用它。直接批准及复核批准均重验原件。旧肯定判断涉及未经这项检查的委托书、或相关原件在签收期间发生变化时返回 HTTP 409。[核查方法](audit-method.md#word-委托书和拍照件的签发依据)

## 委托书签发凭证

当 `policy.mandate_pdf` 为 `pdf-mandate-execution-v1` 时，`graph.mandate_pdf_sources.records[]` 逐份记录委托单元 `unit`、物理文件 `doc`、原件摘要 `original_sha256`、相关物理页 `pages`、委托人签章栏观察 `fields` 和嵌入式签名 `signatures`。状态 `typeset` 指仅见排印内容，`visual` 需看图核实，`current` 和 `earlier` 分别指所签的提交版和较早修订，`mismatch` 指签名校验不符，`review` 指未能完整核验。签名记录中的 `certificate_sha256` 用于辨认同一证书。

H01 的 `delegations[].mandate_execution` 列出本侧委托的签发凭证 ID。`mandate_pdf_source` 从委托单元指向凭证，证据依次包含文件、物理页和该单元的签章字段。`supports_result` 可追到相应发现。履约及实付引用同一凭证时，可由本版 H04 或 H05 找回相同原件。旧版肯定判断依赖该 PDF 时，批准签收会返回 HTTP 409 并要求重审。[方法和法律来源](audit-method.md#谁签发了书面委托)

## 定位固定版付款条件

`/workpaper/{case_id}?rev={rev}&view=payment-checks&stage=H04-7` 打开该版 H04-7。企业入口使用 `/w/{workspace_id}/workpaper/{case_id}`。省略 `stage` 时按原有顺序打开付款检查。版本号、视图或期款编号格式不符时返回 HTTP 400。格式有效且本版未收录的编号由界面提示，可在本版检查中重新选择。[合成底稿示例](http://127.0.0.1:8000/workpaper/00eef8bd06734c78bf73f10d85dd24a1?rev=4&view=payment-checks&stage=H04-7)

## 验收 PDF 签署检查

`policy.acceptance_pdf` 使用 `pdf-acceptance-execution-v1`。每个 PDF 验收或复验单元在 `graph.acceptance_pdf_sources.records` 保存原件摘要、物理页、签字字段、签名校验结果及覆盖范围。`2026.11.27.01` 起，H02 的 `acceptance_execution` 显式列出所据记录。首版 `2026.11.26.27` 将相同记录列在发现的 `evidence` 中。由 `acceptance_pdf_source` 可回到该单的来源，由 `supports_result` 可查引用它的判断。工作台的「交付验收」可从签署状态进入对应 PDF 的署名栏。

`typeset` 表示原件仅见排印内容，`visual` 表示有图像或其他需核实的版面元素。电子签名区分 `current`、`earlier`、`mismatch` 和待查的 `review`。旧版肯定结论若依赖待核验收 PDF，批准前返回 HTTP 409 并提示重审。[审计方法](audit-method.md#验收-pdf-的实际签署依据)

## 共同签认与实际扣款时刻

规则 `2026.11.26.24` 的 `acceptance_authority` 标记为 `named-acceptance-signatures-v5`。约定两人共同终验、回单能对应到本合同的验收款时，H05 的 `signer_timing` 保存按日比较，`clock` 保存同日可用的时刻证据。其 `days`、`signers`、`debit` 指向逐人日期、逐人时刻与实际扣款栏，`rows` 包含当笔回单上可辨的打印、受理等其他时间。各行属于物理页，持有原文、行号和模型观察引用。页图上的位置存于对应 `calls.pages[].signer_timing_rects`，可从归档原件重新分页校验。

仅在合同、终验人、期次、成功回单与各方归属均能核实，且同日所需时刻使用明确的 UTC+08:00 时比较先后。`before` 提示早付风险，`after` 仅说明扣款晚于具名签认。精度重叠为 `overlap`，缺件、时区待核、相互冲突分别为 `missing`、`zone`、`conflict`，来源或适用范围待核为 `scope`。其他日期按原有日期程序比较。合同效力、验收质量和其余付款条件各自保留审计发现。[水印演练](samples/README.md#同一天签认和扣款)

## 合同付款条款的 Word 批注

规则 `2026.11.26.18` 在 `policy.contract_word_reviews` 和 `graph.contract_word_reviews.format` 登记 `word-contract-payment-comments-v1`。物理原件、审阅部件、选区和页图的结构沿用 Word 验收审阅格式。合同的 `location.printed` 另存打印层完整原行，允许汉字与随后数字之间因排版出现的单个 ASCII 空格。数字内部的空格、缺字或重复匹配都会使行定位失去依据。

分期安排 H03 的 `contract_comments` 带有 `status`、`whole`、`documents`、`notes`、`clauses` 和 `evidence`。`clauses` 按批注 ID 记录对应的付款条款字段，未知为 null。已定位到一个已核付款条件、且全文明确限定为该期拟增加签认单据的批注，只进入该期的 H04、对应的 H05 和适用的 H06。范围未明、扩展审阅记录和不可读取的合同进入整份付款安排复核。计算沿用正文中可核实的比例。已有提前支付或其他更严重的疑点继续保留。

`contract_word_review_source`、`contract_word_review_comment` 和 `contract_word_review_anchor` 连接物理原件、审阅记录、批注及页。每项发现以 `supports_result` 引用自己的依据。当前版离线复算、直接签收和复核签收均从实际 Word 原件重建审阅记录。旧版可以按出具版本复算，旧相符结论涉及尚未核清的合同批注时，签收需要重新审计。[完整演练](acceptance.md#合同分期付款批注)

## Word 验收审阅记录

规则 `2026.11.26.17` 在 `policy.acceptance_word_reviews` 和 `graph.acceptance_word_reviews.format` 记录 `word-acceptance-comments-v1`。验收和复验的 Word 文档逐份登记。每个 `documents[]` 记录绑定物理文件、所属审查单元、原件摘要、支持范围和批注总数。可读的 DOCX 同时登记正文 XML 摘要，有批注时还登记关联部件及其摘要。

`notes[]` 中的 `text`、`author`、`date` 和 `key` 来自 Word 文件。可确定单段选区时，`anchor` 保存段落序号、完整引文、按 Unicode 码点计算且右端开区间的偏移、所选文字。有唯一打印行时，`location` 保存页码、行号、页图及页文 SHA-256，以及与该行对应的字段 ID。旧格式 `.doc` 或不可读部件记为 `unreadable`，扩展审阅记录和支持范围内检出的修订痕迹记为 `partial`。跨段或无法唯一匹配的选区进入人工复核。每份原件最多摘录 64 条批注，每条最多 1,024 个字符，未完整显示的文字带有 `shortened` 标记。

H02 的 `acceptance_comments` 返回审查状态、文件、批注及引用。图谱通过 `word_review_source`、`word_review_comment`、`word_review_anchor` 连接原件、批注及物理页，通过 `supports_result` 连接实际引用它们的发现。正文的已核“合格”字段与明确限定数量核验、要求另行验收的批注同时成立时列为风险。其他审阅意见需核实，已有质量问题继续列在报告中。离线校验和批准前核对都从原件重建记录。旧版中的相符结论若遗漏所据 Word 的待核审阅意见，批准前要求重审。[工作底稿视图](http://127.0.0.1:8000/workpaper/84c4fa7a1a8e4dd594a03717614ed7ef?rev=7&view=acceptance-comments)

`GET /api/controls` 提供现行程序、制度出处及对应关系。规则目录支持 `/app#rules?rule=H02&source=receipt`，可以加 `q` 保存当前检索。仅带 `source` 时打开出处及其引用程序。归档底稿取本版的 `policy.sources`、`policy.rule_sources` 及已有图谱引用。[查看现行规则目录](http://127.0.0.1:8000/app#rules?rule=H02&source=receipt)

## PDF 供应方原页

在存在合同和验收单的审查范围内，`graph.supplier_page_sources.pages` 逐页记载需进一步核对的 PDF。每条记录绑定物理原件、页码、审查单元、原件与页图 SHA-256，以及实际存在的 PDF 签署检查。图谱从原页以 `supplier_page_source` 边指向 `supplier_page_inspection` 节点。H02 的 `acceptance_reservations.supplier` 同时公开原行、已定位名称、`page_inspections` 及可支持合同排印内容的 `matching_print`。

| 原页状态 | 可复核内容 |
| --- | --- |
| `same_print` | 签名前首版的字节终点与摘要、两版的页图和文字摘要、行框一致性、供应方原行及坐标。用于 H02 还须核实原行字段与引用范围。 |
| `annotations` | 已检查项目的序号、PDF 类型、可读取批注及签署原因。最多收录前 64 项，每项文字最多 512 字符，截短标记与总项数一并保留。完整内容见原始 PDF。 |
| `review` | 资料或版式尚不足以复算两版，支持的程序维持人工复核。 |

规则 `2026.11.26.15` 使用 `pdf-supplier-pages-v1`，自 `2026.11.26.16` 起，`policy.supplier_page_inspection` 与图谱标记均为 `pdf-supplier-pages-v2`。该版区分签名控件、签署原因、其余待核签名属性和普通批注。其中 `signing_reason` 留存 PDF 中的原文。审计员或复核人确认通过时，系统都会重新读取原件。旧版相符的验收若引用了另有签名属性的原页，须重审后签收。网页入口为 `/workpaper/<case_id>?rev=<rev>&view=suppliers`。[检查程序](../server/supplier_pages.py) · [固定案例](acceptance.md#验收供货主体批注和签署原因)

## PDF 合同签署凭证

从规则 `2026.11.26.14` 起，`policy.pdf_execution` 为 `pdf-execution-v1`。图谱按已识别的合同资料匹配物理 PDF 原件。每份原件在 `graph.pdf_execution_sources.documents` 中记录原件摘要、字节数、所属审查单元和已填写的签名记录。支持范围内的记录带有 PDF 修订序号、已签范围终点、摘要算法、签名覆盖范围和证书指纹。归档校验会重新读取原件并复算这些字段。

H01 的 `effect_review.pdf_execution` 引用原件检查节点、审查单元、合同页及签署栏。纯排印和需要核图的两种无嵌入签名情形分别标记为 `typeset`、`visual`。其余状态为 `current`、`earlier`、`mismatch`、`review`。当前文件与较早修订的签名完整性均可校验。`mismatch` 对应已支持的签名与其覆盖内容校验不符。格式不支持、记录不完整或仅含文档时间戳时保留待核。网页固定版本链接接受 `view=signatures`。[原件检查实现](../server/pdf_execution.py) · [公开示例数据](../frontend/assets/pdf-signing-samples.json)

## 合同原行与转录

规则 `2026.11.26.11` 使用 `policy.contract_folios=contract-payment-folios-v2`。可复核的排版差异在对应的 `graph.contract_folio_sources.lines[]` 增列 `transcription`。其中 `ref` 指向同行的唯一观察，`quote` 和 `value` 保留转录，物理原行仍取该行的 `quote`。`form` 表示日期、数量、摄氏温度限值或分期比例。依据 `basis` 为 `visual_check` 时可查两次模型调用的输入与结果，为 `field_receipt` 时可查当时的人工核图回执。程序逐项核对行框、原件及页图摘要。

原件的期款数字中间有空白或出现可能被折叠的数字字符时，原行在 `ambiguous_body` 中保留完整条款，H03 页状态为 `numeral`。受影响期款的 `stage.share` 为空串，验收款回单据此停止计算应付额。此项也检查单页合同。只在单页付款表完整、疑点限于另一行比例、其他已明示比例均为正且合计小于 100% 时，其他期次才继续按自己的签署、验收或质保条件审查。[规则实现](../server/folio_transcription.py) · [合成 Word 样例](samples/word_percentage.py)

## 多页合同的付款依据

自规则版本 `2026.11.26.10` 起，`policy.contract_folios` 为 `contract-payment-folios-v1`。有付款约定的多页合同在 `graph.contract_folio_sources` 留存物理页、原行、文件和页图 SHA-256、对应观察及原文支持状态。证据边 `contract_folio_basis` 从原页指向条款行。`calls.pages[].contract_folio_rects` 留存相关行的原图坐标，可从原件重新分页校验。

H03 的 `contract_folios` 包含各页的 `stages`、`issues`、默认定位 `focus` 和正文合同号 `root_ref`。状态包括普通续页 `continued`、编号不符 `foreign`、拟议条款 `provisional`、独立附表 `attachment` 和其他证据缺口。`standalone` 可指向正文中明确独立执行的首款。通过 `/workpaper/<case_id>?rev=<rev>&view=contract-pages` 打开指定版次。企业空间沿用工作区授权。旧底稿可按原规则回放，旧版相符结果引用未核清的付款续页时，签收会要求重新审计。

## 设备试运行

规则 `2026.11.26.09` 使用 `policy.reinspection_wait=contract-reinspection-wait-v2`。归档的 v1 继续按原版本核验。v2 在有明确连续试运行条款时同时读取初验原页。设备、数量、复验签认、区间口径及运行原行通过已有的 `reinspection_time_basis` 边定位。原页有字而模型漏录的日志行仍进入核查。

H02 的 `reinspection.timing.operation` 记录合同设备 `serial`、日志设备 `log_serial`、依据 `sources`、逐段 `intervals` 和最长连续无异常时长 `longest_seconds`。信息不足时数值为 null。区间按北京时间表达，每个区间有原行 `ref`、`start`、`end`、`seconds` 和 `normal` 或 `fault` 状态。计算所得 `gaps` 分别引用两端的 `before_ref` 和 `after_ref`。试运行达到要求、缺段、故障分别为 `run_met`、`run_gap`、`run_fault`。其他待核原因包括 `run_device`、`run_record`、`run_short`、`run_overlap` 和 `run_window`。只有已建立归属和时间基础的程序才给出连续时长。固定版本入口为 `/workpaper/<case_id>?rev=<rev>&view=trial`，企业空间使用原有企业前缀和鉴权。

## 合同复验间隔

规则 `2026.11.26.08` 以 `policy.reinspection_wait=contract-reinspection-wait-v1` 标记本项程序。`graph.reinspection_wait_sources` 记录合同、变更、整改、复验的审查页和引文，包括文件及页图摘要、物理行号、事实引用和记时精度。页节点通过 `reinspection_time_basis` 连接到 `reinspection_time_line`。模型漏录的印刷行也能生成可定位的引文。未触发本项核对时，页和引文集合为空。

H02 的可选 `reinspection.timing` 含 `required_hours`、`term_ref`、`repair_ref`、`start_ref` 和 `report_ref`。`above_seconds` 和 `below_seconds` 是可能间隔的严格下、上界，单位为秒。仅有报告日期时下界为 null，`start_ref` 也为 null。不可证的约定时长或边界各自为 null。

| `state` | 审计含义 |
| --- | --- |
| `met` | 明确的实际开验与整改时点支持该项最短间隔 |
| `early` / `report_early` | 实际开始过早，或签认单上的日期已早于等待期届满 |
| `boundary` / `start_missing` | 精度跨过门槛，或缺开始时点 |
| `operation_pending` | 连续试运行及无异常记录待核 |
| `terms_pending` / `events_pending` / `chain_pending` | 合同范围、原件时点或整改归属与签认待核 |
| `conflict` | 明载时刻与其日期或复验单日期冲突 |

签收旧版“复验已关闭”时会按原页核对遗漏的等待条件。有待处置事项返回 HTTP 409，历史版本仍可按当时规则离线复算。查看对应版本的交互使用 `/workpaper/<case_id>?rev=<rev>&view=reinspection`。

同一固定版本支持 `view=entities` 打开“知识图谱 → 按业务对象”。企业底稿使用 `/w/<wid>/workpaper/<case_id>?rev=<rev>&view=entities`。与其他视图共用版本和租户权限校验，不能在同一链接混用 `fact`、`finding` 和 `view`。选择器仅消费该版图谱中可回查原件的关系，完整的档案仍从原有报告与证据包接口取得。

## 复验原件的逐行核对

分期回单的验收依据支持固定版本链接 `/workpaper/{id}?rev={版本}&view=payment-acceptance`。附加 `&receipt=H05-9` 可直接定位该版实付检查的回单。企业实例使用相同的 `/w/{wid}` 前缀和底稿访问权限。

固定版本的底稿入口支持 `/workpaper/<case_id>?rev=<rev>&view=reinspection`。有权限查看该版底稿且存在整改复验记录时，页面直接定位到履约时间线。企业入口在相同路径前加 `/w/<wid>`。

规则 `2026.11.26.07` 使用 `acceptance-reservations-v4`。`graph.acceptance_reservation_sources.final_register` 保存纳入复验的页、文字层覆盖和另列原文。每条 `reinspection_register_line` 从该单据指向对应物理页，并携带原文、行号和已关联的事实 ID。读图引文的行号为空。

报告 H02 的 `reinspection.register` 包含本次复验范围内的这些行、影像待核页和审计状态。`open` 表示原页有未结事项，`conditional` 表示附条件签认，`reported_closed` 表示另列关闭而相应依据待核。`matched` 对应已经核实的同号、同对象整改复验。`clear` 仅表示该处明载无未结项目。`unreviewed` 需要读原文判断。旧版归档保留当时结论。对曾被判为相符而按现行复验程序仍有疑点的底稿申请签收，接口返回 HTTP 409。

## 前款回单与验收款时点

规则清单的 `prior_installment` 为 `prior-installment-bank-evidence-v1` 或 `v2` 时，`graph.prior_installment_sources` 记录检出的原约定、单据归属、页和印刷行。`prior_installment_source` 从原页连接至该约定。v2 还标识可逐字确定、单独确认首款到账的付款约定 `credit_only`。它只作用于验收款，原页另列的终验签认人仍须核对。存在约定时，以案件提交记录的上海日期固定 `prior_installment_as_of`。

受影响的 H04 和逐笔 H05 返回 `prior_installment`。其中 `target_stage` 与 `source_stage` 指向条款，`base` 包括合同总额、币种、单位与引文，`records` 逐笔保存金额、日期、归属、流水等原始字段引用。`expected` 为首款约定，`seen` 为具备核对条件的已见金额，`covered_on` 为达到约定金额的原件日期。对于日期可核的验收款，`before` 和 `on_day` 分别是实付日之前和当天的已见首款。金额为两位小数字符串，未知为 null。整项结论仍须结合该发现的 `status` 和其他履约检查。旧版可按发布规则重放，历史正向结论签收前须核查是否遗漏前款约定。

## 逐台检验与抽检记录

程序清单的 `inspection_coverage` 为 `inspection-coverage-v1` 时，`graph.inspection_coverage_sources` 保存原页及分类原行。每行含物理文件、页、归属单据、逐字引文、原生行号和对应字段。图谱用 `inspection_coverage_source` 连接原页和原行，用 `supports_result` 将依据连接到实际引用的发现。影像或无法定位的候选保留页码。

H02 的 `inspection_coverage` 返回方式 `mode`、合同下限 `required`、验收自报数量 `declared`、有可对应读数的设备数 `tested`、清单 `equipment` 及逐条 `measurements`。空值表示该数量待核，零表示本版确实计得零条或原文明确为零。每条读数附原行编号、设备编号、原文数值和按合同限值比较的结果。重复读数全部保留。旧版未核实的阳性结论可按当时程序重放，签收前如现行程序发现遗漏须重审。

## 浏览器入口

| 路径 | 内容 |
| --- | --- |
| `GET /` | 产品首页，浏览固定合成采购的合同、验收和回单，逐期查看付款条件。首页加载的字体、图像和演示均由同源提供。 |
| `GET /app` | 工作台。本机审计员首次进入打开付款台账，可从表头的显示设置改为按 AI 建议分组。企业模式根据会话进入登录页或所属工作区。 |
| `GET /showcase/{filename}` | R7 分期采购公开 `contract.pdf`、`acceptance.pdf`、`transfer.pdf`。R9 签章公开 `signing-contract.pdf`。R11 设备检测公开 `inspection-contract.pdf`、`inspection-acceptance.pdf`。六份水印原件均有固定摘要。 |
| `GET /workpaper/{id}`、`GET /w/{wid}/workpaper/{id}` | 校验版本及引文、发现参数，转入 `/app` 的相应底稿。旧的根路径片段书签和邀请链接在浏览器中转入相同工作区。 |

## 合同签章主体的原行

从 `contract-effect-sources-v5` 起，H01 每一方的 `field_sources` 逐项列出来源行、来源类别、可对应的字段及模拟或实际核图所据版本。类别为 `text`（原文字层）、`image`（影像观察）、`mixed`（需要核图的混排原行）或 `unlocated`（原行待定位）。字段有异议时另记 `disputed`。图像候选的 `line` 为 null。无可读栏位的合同影像仍在 `effect_review.mixed_pages` 中，可按实际文件和页码核对。旧版有已核影像但漏列签章名称差异时，通过签收返回 HTTP 409，须生成新底稿供复核。

`report.graph.contract_effect_sources` 的 v4 保留 `signing_rows`。每行包含合同归属 `unit`、物理文件与页码、原文 `quote`、行号 `line`、已有观察 `facts`、甲乙方及行的用途。图像观察的物理行号为 null。原生文字层可以在模型漏读时独立提供原行。固定版 H01 的 `effect_review.party_seals` 给出对应行、比较结果、引用以及已比较的两个端点。可在图谱中跟随 `contract_signing_source`、`contract_seal_name_comparison` 和 `supports_result` 重查来源。未触发这项检查的底稿沿用原展示。

旧报告仍可按固定版本导出、回放。对旧版肯定性 H01 尝试通过签收时，服务按同一合同原件重新核对签章主体。已发现差异或资料不足时返回 HTTP 409 并要求重审。

## 付款放行依据和实付先后

固定底稿自规则 `2026.11.25.26` 起带有 `policy.payment_releases = stage-payment-release-v1`。在 `report.graph` 中，`payment_release_sources.pages` 和 `.lines` 留存核对范围、分册、文件、页、文字行、逐字引文、角色和所关联的观察。每条 `payment_release_basis` 边从分册指到原页。使用某行还需该项发现的 `supports_result` 边和证据引用。图谱按北京时间保存 `payment_release_as_of`，签收和离线复核时可核对原始提交记录。

H04 和已归期 H05 在 `payment_opinion.release` 单列放行审查。原暂缓意见仍可审查。`state` 为 `matched`、`absent`、`pending`、`signer_mismatch`、`reference_mismatch` 或 `future`。`required`、`signer`、`held_on`、`signed_on`、`as_of` 记录可核实的人名和日期。`sources`、`units`、`evidence` 及 `*_ref` 可用于回查文件、页或对应观察。H05 另有 `paid_on`、`paid_ref` 和 `timing`。其中 `before`、`same_day` 和 `after` 均以回单相对放行日表述，缺少先后依据时为 `unknown`。原件未支持的专门日期或观察引用可为 `null`。[核对方法](audit-method.md#已暂缓的验收款何时可以恢复支付)

## 验收原件的付款意见

固定版底稿 `GET /api/cases/{id}/reports/{rev}` 自规则 `2026.11.25.25` 起使用 `policy.acceptance_reservations = acceptance-reservations-v3`。`report.graph.acceptance_reservation_sources.payment_opinions[]` 保留文书分册 `unit`、文件 `doc`、页码 `page`、原生行号 `line`、逐字引文 `quote` 和关联观察 `facts`。影像观察的行号为 `null`。原生文字可以直接构成逐字依据，此时 `facts` 可能为空。每条 `acceptance_payment_opinion` 边连接分册和留存原页。

受影响的 H04 和已归期 H05 带有 `payment_opinion`。其中 `state` 为 `hold`（暂缓）、`conflict`（同一文书意见相反）、`assent`（原件载明同意）或 `unresolved`（有待解释）。`notes[].scope` 记录 `all`、`phase` 或 `unresolved`。`record_dates[]` 记录验收日期及其事实编号。`evidence` 关联范围、原页和意见，工作台只从本项已引用的依据定位。字段结构及本项状态可从离线证据包复核。[方法说明](audit-method.md#验收报告另有付款意见)

## 验收款付款条款的适用版本

`GET /api/cases/{id}/reports/{rev}` 返回固定版本。规则 `2026.11.25.24` 使用 `policy.quality_addenda = contract-addendum-v4`。协议出现付款条款变更时，`report.graph.quality_addenda.payments` 保存所涉原合同和补充协议的页、印刷行及关联事实。`payment_amendment_basis` 从文书连至原页。旧版底稿按各自存档的数据和规则展示、复算。

| 发现中的字段 | 解释 |
| --- | --- |
| `payment_change.scope_clear` | 已确定只为对应的一期新增收票前提。归属或范围待核时，H03 附上判断和所据原页。 |
| `original_ref`、`previous_ref`、`revised_ref` | 分别对应原合同付款行、协议记载的原条款及新条款。`scope_ref`、`timing_ref`、`effect_ref` 指向变更范围、适用时点、生效约定。均位于 `payment_change` 内。 |
| `buyer_on`、`seller_on`、`effective_on` | 分别为两个盖章日和已核实的协议生效日。盖章日期随 `buyer_date_ref`、`seller_date_ref` 定位，未确定的日期为 `null`。 |
| H04 的 `payment_change.applies` | `amended` 表示现有原件支持使用变更条款，`pending` 表示待核。H04 的 `status` 还考虑终验、收票等本期条件。 |
| H05 的 `payment_change.applies` | `original` 或 `amended` 表示当笔实付适用的条款，`same_day` 表示需核盖章及支付时分，`pending` 表示依据不足。随附 `paid_on`、`paid_ref` 和逐项 `evidence`。 |

总体建议读取 `report.result.verdict`。某笔实付采用原合同，或现有材料已补齐收票，均不能单独决定整案是否通过。[逐笔审计方法](audit-method.md#一笔验收款应当使用哪版条款)

## 签约权限与合同原文

自规则 `2026.11.25.27` 起，固定版底稿的 `policy.delegation_checks` 为 `written-contract-mandate-v5`。H01 的 `delegations[]` 在所交委托书已归属且两项日期有据时含有 `issuance_order`。其中 `state` 表示合同签约相对于委托书出具的次序，取 `before`、`same_day` 或 `after`。`signed_refs` 引用合同签约日期观察，`issued_refs` 引用委托书出具日期观察，两者均须位于该代理审查及本项发现的证据中。资料缺失或归属不清时可无此对象。

定版的 `signed_on`、`issued_on`、`valid_from`、`valid_until` 可分别复查。委托书在签约后出具属于待核风险，只有同一日期时不能证明当日先后。旧版可按原规则离线复算，对旧版同日且已判授权相符的结果发起通过签收，会返回 409 并提示重新审计。[相同原件的 R4 与 R5](acceptance.md#委托书出具与代理签约的先后)

从规则版 `2026.11.25.22` 起，`policy.delegation_checks` 为 `written-contract-mandate-v4`。H01 的 `delegations[].limits` 记录逐条限制的 `field_ref`、`kind`、`status` 和可核对的 `comparison_ref`。比较两端均位于本条发现的取证范围内。委托书文字原页的 `text_only` 标记用于识别可能另含影像附注的页面。

禁止预付且分期原文明确仅以合同生效为支付条件时提示签约风险。比对签约上限须有同一合同的含税总价、明确的人民币元及可定位的完整原行。超过上限提示风险，多个额度冲突、要求另行批准、金额口径不明或授权日期断字均留给审计人员核实。底稿保留已有的交付和实测结论。旧版仍可复算，旧版曾认可的含限制授权须经现行程序核对后才能据以签收。[水印案例与验证结果](acceptance.md#2026-11-25--合同签约权限的四笔演练)

## 整改完成依据

`policy.repair_completion = repair-completion-v1` 的底稿在 `graph.repair_completion_sources` 留存整改原页、可定位行和影像观察。每行保存 `unit`、`doc`、`page`、`line`、`kind`、`quote` 和 `facts`。原件有文字、模型漏提时，行号和完整原文仍在，`facts` 可为空。影像观察的 `line` 为 null。`repair_completion_basis` 关系从整改资料指向原页，记录该行及可用的观察编号。

H02 的 `reinspection.steps` 中，`role = repair` 的步骤含 `completion`。其中 `status` 表示对完成日和原页附注的核对结果，`date` 只在日期原行唯一且可复核时给出。`mixed_pages` 保留需通读的影像页。整项缺陷能否关闭看 `reinspection.state`，最终审计建议看 `result.verdict`。历史底稿可能没有 `completion`。四种演练均可通过固定版本的发现链接打开。[本机验收记录](acceptance.md)

## 每批验收所据的标准版本

`policy.delivery_batches` 为 `contract-delivery-batches-v7` 或 `contract-delivery-batches-v8` 的底稿支持逐批选用标准。H02 的 `quality_change.state = by_batch` 表示已有一份范围明确且按约生效的前瞻性质量协议。各次验收的判断分别在 `batch_acceptance.records[].standard` 中。

| 字段 | 含义 |
| --- | --- |
| `state` | `original` 按原合同，`applied` 按补充协议，`pending` 需核实该批适用版本。 |
| `effective_on`、`date_ref` | 经核对的协议生效日和本批验收日期的事实编号。原件不足时相应值可以为空。 |
| `criterion`、`criterion_ref`、`reading_ref` | 适用标准全文、标准原件引文、本批实测引文。待核版本没有已选标准。 |
| `evidence` | 版本和读数所据引文。与本批挂钩的 H04 保留这些引文及协议所属资料。 |

图谱关系 `batch_quality_comparison` 从标准引文指向本批的实测引文。关系含批次、所用版本、原件依据。验收是否合格及期款条件分别读取 H02 与 H04。原页查看和双栏对照均通过原有带 `rev` 的页图端点取数。

`policy.quality_addenda = acceptance-addendum-v3` 增加了标准变更所据日期的原行核对。原字段、引文或日期数字无法对应时，相关日期返回 `null`，原始观察仍在 `graph.facts` 中可审查。

## 分批验收备注与付款意见

自规则 `2026.11.25.18` 起，`policy.delivery_batches` 为 `contract-delivery-batches-v6`。`graph.delivery_batch_sources.remarks` 保留范围明确的数量暂收记录、涉及全部付款的原文及付款栏指向的影像或附件。每条含文档、页、原文、文字层行号及原始观察编号。影像引文的 `line` 为 null。

H02 的 `batch_acceptance.records[].inspection_notes` 保存已归属本批的数量核对备注，`batch_acceptance.payment_holds` 列出需核实适用范围和日期的付款意见。图谱的 `batch_inspection_note` 从交付批次条款连到原页，`batch_payment_hold` 从受影响的付款条款连到原页。两种关系都保留行号和证据。历史底稿仍按发布程序复算，旧版相符期款若有待核付款意见，申请通过签收时需先重审。

## 董事会审批范围及原页

规则 `2026.11.25.17` 的 `policy.contract_effect` 为 `contract-effect-sources-v3`。归属于董事会审批记录的页加入 `graph.contract_effect_sources.pages`，带有 `kind=board_approval`。需复查的原文进入同一结构的 `conditions`，带有 `kind=approval_note`、`doc`、`page`、`line`、`quote` 及 `facts`。原生文字层行号自 1 起，漏提行可有空的事实列表，纯读图引文的行号为 `null`。

H01 的 `effect_review.approval_pages` 列出该发现所据的审批页。其 `conditions`、`mixed_pages` 与 `evidence` 可以定位原件、附注和需通读的影像。H04、H05 通过同版页引用关联到所据决议。旧底稿沿用出具时的规则回放。申请通过签收时，若旧版 H01 判为相符而现存审批原页还有未核的附加内容或影像，服务返回 409，请求保留旧版并重审。

## 设备型号的核图异议

从规则 `2026.11.25.16` 起，`policy.equipment_models` 为 `printed-equipment-models-v4`。合同、验收或复验的型号引文仍有人工异议时，`graph.equipment_model_sources.review_holds[]` 指明对应的 `doc`、物理页 `page`、单据 `unit`、角色 `role`、原文 `quote` 与观察编号 `facts`。能逐字定位时附原行号 `line`。从观察的 `attestation` 可读取经办人、意见和操作版本。

H02 在实际依赖该引文的 `equipment_models.records[]` 中保存相同的 `review_holds`，并记为 `comparison=unresolved`。图谱暂停出具这一对型号的比较关系。H04 各期与 H05 回单沿所依赖的验收继续判断。没有待处理的型号异议时省略 `review_holds`。旧版结果可按原规则复算，有未处理型号异议的旧版验收底稿申请通过签收时须先重审。

## 设备换货交接与最终复验

规则 `2026.11.25.15` 使用 `printed-equipment-models-v3`。识别到设备换货交接原件或验收页所引交接单号时，`graph.equipment_model_sources.exchange` 保存候选单据及实际页行。每条原行包含物理文件、页码、行号、逐字引文和观察编号。影像中的引文按观察定位，`line` 为空。

H02 的 `equipment_models.exchange.checks` 给出每项判断及其依据。交接单的范围、合同及主体、所引单号、型号、退回清单、换入清单、实际交付记载、交接时点、双方签认和最终复验分别显示状态。单号和归属可确认时，图谱中的 `equipment_exchange_returned` 连接初验和交接页，`equipment_exchange_received` 连接交接和复验页。边的状态表示对应清单的核对结果，整笔换货结论见 `exchange.status`。

全部检查成立时，`equipment_models.sequence.outcome` 为 `replacement_verified`。有金额差异以外的未决事项时，H04 继续依合同各期前提给出结论。验收不明时，H05 也会保留实付款日和未证实的履约前提。历史底稿沿用发行时的程序复算。

网页用 H04、H05 各自的 `scope` 和 `evidence` 确认本期引用的交接原页，再链接 `exchange.checks` 中的具体检查。换入编号差异可从相应验收款直接定位，交接单另列付款约定时可从受影响的期款定位到该原行。

## 约定设备型号与实收型号

规则 `2026.11.25.14` 使用 `printed-equipment-models-v2`。遇有复验时，H02 的 `equipment_models.sequence` 记录原验收、整改、复验资料按既有程序核对后的 `record_chain_state`，以及型号核对的 `outcome`。`records[].inspection_role` 按原单与缺陷关系区分 `original`、`final`，支持标题仍为「验收报告」的复验单。

| `outcome` | 所据材料及含义 |
| --- | --- |
| `same_model` | 原验收与复验所列型号均与约定相同，缺陷的关闭另依整改和复验记录。 |
| `replacement_unverified` | 原单型号不同，复验写回约定型号，缺陷记录可衔接，实物换货与交接尚待证明。 |
| `final_differs` | 有对应的复验记录，复验实收型号与合同约定仍不一致。 |
| `model_unresolved`、`links_pending` | 初验或复验的型号不完整，或原单、整改、复验的关联尚待核实。 |

`record_chain_state=closed` 表示三份资料中的缺陷编号、措施、签认及复验关闭记载能够衔接。若设备身份仍待核，H02 的 `reinspection.state` 保留 `open`，验收款和质保金继续待核。v1 底稿按当时规则复算。申请通过签收 v1 中存在整改前后型号差异的底稿时，接口返回 409 并提示重审。

该程序首次发布于规则 `2026.11.25.13`，其标记为 `policy.equipment_models=printed-equipment-models-v1`。报告的 `graph.equipment_model_sources` 保存涉查原页和型号引文。每个 `lines[]` 元素保存原件 `doc`、物理页 `page`、逻辑单据 `unit`、角色、原行号 `line`、原文 `quote`、原值 `value` 和同一原行的观察 ID `facts`。只有图像引文时行号为空。识别到型号的文字行可独立留存，模型漏录时 `facts` 可以为空。

H02 的 `equipment_models` 包含约定原行 `ordered`、逐份验收或复验的 `records[]`、汇总状态、理由和证据。每份记录的 `received` 指向实收原行，`identity` 保留合同号、双方和标的的关联结果与双方引文，`comparison` 取 `match`、`different` 或 `unresolved`。`status` 另行反映条款、归属及复核因素。例如两原件列示不同型号、合同生效尚待证时，记录可同时为 `different` 和 `risk`。型号完全相符时，H01 的批准条件及 H02 的实测质量仍分别计算。

可逐字比较的两条原行产生 `equipment_model_comparison` 图关系，保存双方物理页、各自原行号、审查状态及用于关联单据的观察引用。型号遮盖、替代条件或归属不清时，原件仍供查看。验收记录分别参与依赖该单据的 H04 和 H05 判断。签收和离线校验会核对原页、所载型号及关系。旧版载有设备型号且已有肯定验收或付款判断的底稿，需按新程序重审后签收。

## 同一次提交的分期回单

规则 `2026.11.25.12` 在报告中保存 `policy.stage_payments=submitted-stage-transfers-v1`。当合同履约程序识别到多份回单或同页有多组交易栏位时，`graph.stage_payment_sources` 列出银行单据 `banks`、所核原页 `pages`、原文附注 `notes`、待归属单据 `unknown_units` 及单笔边界待核的单据 `ambiguous_units`。附注保留原件、页、行号、引文以及能与原文相连的观察 ID。

每个涉及实付的期次生成一项 H06。未能唯一归期的回单另列一项。每项的 `stage_payments` 包含以下字段。

| 字段 | 内容 |
| --- | --- |
| `state` | `balanced` 表示本次合计与约定相符，`partial` 表示少于约定，`over` 表示超过约定，`unresolved` 表示计算或归属依据待核。 |
| `expected`、`seen`、`difference` | 原约定金额、本次所见成功流水去重合计、合计减去原约定。人民币元金额用两位小数字符串表示。无法支持某项数值时为 `null`。 |
| `base`、`records[]` | 合同原值、逐笔回单。`inputs` 中每个可核字段含观察 ID `ref` 和原行值 `value`。副本的 `duplicate_of` 指向已计入的单据，两张回单的原页均保留。 |
| `condition`、`timing[]`、`reasons[]` | 本期 H04 条件状态、每笔 H05 的单据与实付时点状态、影响复算的原因。即使 `state=balanced`，H06 仍可能报告履约证据缺失或提前付款。 |

当 `seen` 有数值时，`graph.edges` 为每笔计入交易保存 `stage_transfer_operand`，其证据引用依次为合同分期条款、合同总额、完整银行流水和付款金额。历史底稿按各自规则快照重放。旧版对多份回单只审了付款时点，且已有肯定判断时，申请通过签收会收到 HTTP 409，并提示先重审该期款。

## 验收合订件的原页归属

规则 `2026.11.25.11` 保存 `policy.receipt_packets=numbered-acceptance-pages-v2`。版本 v2 按原页栏目区分验收单号、复验单号和引用号。同一本册只有一张初验单、另两页分别是已识别的整改与复验材料时，`packets` 为空，H02 的 `reinspection.steps` 保存三种角色及各自原页。规则 `2026.11.25.10` 的 v1 底稿按其原版复算。报告的 `graph.receipt_packet_sources.packets[]` 按上传原件列出审查过的验收页。每条含原件 `doc`、`status` 和 `pages[]`。页记录有物理页 `page`、原文编号 `number`、文字版式标记 `text_only`、待核原因 `reasons[]`、原行 `rows[]`。原行记录字段、页、行号、引文和能与原行逐字对应的观察 ID。

`split` 表示各张验收单可分别核对。所有字段和签认保留物理 `doc/page`，`unit` 指向该页的逻辑单据。每个 `acceptance_page_identity` 关系从逻辑单据指向标题或本单编号，引文包含页 ID 及观察 ID。`review` 表示该组合内的验收依据尚待核实，理由也发布到 `graph.gaps` 的 `receipt_packet` 项。H02 及依赖该资料的付款条件保留相关页的证据引用。签收与离线核验按底稿版本检查归属、页码、文本、图关系及原件摘要。


规则 `2026.11.25.11` 同时使用 `policy.delivery_batches=contract-delivery-batches-v5`。当书面签认条款和对应原单俱全，H02 可记录各页签字人与条款所列姓名是否对应。即使签字观察均已核图，合同尚欠生效审批时，各批结论和付款条件仍显示待核，`completion_on` 为空。可沿 H01 的引文查看缺件，沿 H02 的 `signing.signed` 查看已核的签字。v4 底稿按原有判断顺序复算。

规则 `2026.11.25.09` 使用 `policy.delivery_batches=contract-delivery-batches-v4`。在各批独立付款且另行终验的合同中，H02 的 `batch_acceptance.separate_final.signing_requirement` 保存合同逐字可核的终验签认要求，`required` 是指定姓名，`clause_ref` 定位条款。合同有这项要求、尚缺终验原件时，仍返回要求及空的 `separate_final.records`。

已归属的总单在 `batch_acceptance.records[]` 内以 `role=final` 标识。该单的 `signing` 包含逐人所据的 `signed[]`、`missing_names`、`other_names`、`status` 和 `detail`。原页有签字行而观察漏提时，可用 `doc`、`page`、`line`、`quote` 复查，`confirmed` 为 false。终验的全部条件相符后，`final_named_signature` 从合同指定终验人的观察指向总单上每一条已核签字观察，`batch_named_signature` 仍对应各批自己的签字。归档的 v1、v2 和 v3 继续按各自程序复算。

规则 `2026.11.25.08` 使用 `policy.delivery_batches=contract-delivery-batches-v3`。H02 的 `batch_acceptance.separate_final` 在合同明确约定另行终验时返回 `status`、`detail`、总单所在的 `records[]`，以及各批原件编号的 `basis[]`。每个依据含批序 `index`、文档 `unit`、原单号 `number` 及观察 `number_ref`。已识别的总单在 `batch_acceptance.records[]` 中标为 `role=final`，`refs_ref` 指向其引用栏，`receipt_numbers[]` 保留原件顺序。引用栏缺失时这两个字段分别为 null 和空数组。

另行终验成立时 `deemed_final` 为 false，`completion_on` 取终验单签认的验收日。`batch_final_basis` 从总单的 `batch_receipt_refs` 观察逐份指向对应批次的 `acceptance_number` 观察。人工可从两端打开原页。待核或冲突状态保留原单与引用栏，证据图仅在核查相符时建立这组关系。离线校验按归档规则版本复算。

规则 `2026.11.25.07` 使用 `policy.delivery_batches=contract-delivery-batches-v2`。合同明定分批独立验收付款，且按批或统一指定验收人时，H02 的 `batch_acceptance.batches[].signing_requirement` 保存本批所需人员 `required` 和合同引文 `clause_ref`。每张可归属的验收单在 `records[].signing` 保存签字原行 `signed`、所缺人员 `missing_names`、额外签字人 `other_names`、对照状态和原因。签字原行含资料、页、行、引文及核图状态。原页有字而模型漏读时，事实编号可为空。

每条 `batch_named_signature` 关系从本批合同签认条款指向该批一人的已核图签字行，仅在整批验收有充分依据时生成。签字相符、质量实测超限时，H02 会保留两个判断。H04 按该期对应的批次取证，H05 再核对回单所指的期次及支付日。旧版 `contract-delivery-batches-v1` 底稿继续按出具版本复算。

规则 `2026.11.25.06` 的 `policy.quality_addenda` 为 `acceptance-addendum-v2`。出现交付数量变更线索时，`graph.quality_addenda.quantities` 保存合同、变更协议及验收资料的页清单、数量原行与关键身份和日期栏。每一条 `delivery_quantity_basis` 关系可定位到资料单元、页和行，`evidence` 包含原页及已有模型或人工引文。原生文字行可独立于模型抄录保存。

H02 的 `quality_change.quantity` 列出 `original`、`previous`、`revised`、`accepted` 和 `applicable`。可核数量以 `{count, unit}` 表示，待核值为 `null`。`difference` 为同单位实收减应验，负数表示短收，零表示数量相符。变更的 `state` 为 `applied`、`original` 或 `pending`，质量检测与分期条件仍各有自己的发现。旧版仍按出具时程序复算，旧版终验曾判相符且原页现查见数量变更线索时，申请通过会返回 409 并要求重审。

自规则 `2026.11.25.05` 起，合同未提取到任何付款安排或无法确定唯一现行合同时，每个已识别的 `bank_receipt` 仍生成一项 H05。其 `status` 为 `missing`，没有 `stage`。从 `scope` 和 `evidence` 可定位各自的回单、可见用途、金额、日期以及候核合同页。没有回单时不生成此项。历史版本按原程序复算，申请通过一份漏列可识别回单的履约底稿时返回 409 并提示重新审计。

规则 `2026.11.25.04` 使用 `policy.acceptance_reservations=acceptance-reservations-v2`。H02 的 `acceptance_reservations.supplier` 包含 `status`、`detail`、逐项名称 `names`、所据 `pages` 与 `lines`。名称以资料或分册单元为键，取自受支持的原文字段。`graph.acceptance_reservation_sources.supplier_rows` 列示 `seller` 原行和 `delivery_note` 附注，`supplier_identity_basis` 关系从资料单元连到该页。申请通过旧版底稿时，会重查原已判相符的终验供货主体及第三方交付线索。

规则 `2026.11.25.03` 的 `policy.contract_effect` 为 `contract-effect-sources-v2`。有单独签章日期记载时，H01 的 `effect_review.conditions` 保留 `kind=seal_date` 的原件引文，`effect_review.seals.dates` 按 `buyer_sealed_on`、`seller_sealed_on` 保存证据支持的日期。`declared_on` 为原件所列生效日，`completed_on` 为按约定核准的最后盖章日，未核清时为 `null`。旧版仍按原规则回放，申请通过时会重新核验所据主合同的日期。

基础地址为 `http://127.0.0.1:8000`。接口与前端同源。审计资料只在当前电脑的本地工作区共享。所有时间戳以 UTC 保存，网页按北京时间显示。

创建任务时可提交 `profile=cn-contract-performance/v1` 审查合同履约与分期。当前规则在采购及银行回单范围也执行 H01–H05。报告的 `findings` 保留各程序的 `status`、`evidence` 和 `scope`。已识别的 H04/H05 期次还包含 `stage.name`（期名）、`share`（百分数文本）、`clause`（本期条款）和 `clause_ref`（完整原文的证据编号）。缺少证明的项目仍进入报告。

涉及整改的 H02 可包含 `reinspection`。其中 `state` 为 `open` 或 `closed`，`steps` 按原验收、整改、复验三种角色列出实际收到的来源。每步保存 `role`（`original`、`repair`、`final`）、`unit`（文件或分册页）、`date`（ISO 日期或 null）及 `evidence`（原页证据编号）。当次是否可以据此认定验收或付款条件满足，分别由 H02、H04 和 H05 的状态说明。

当 `policy.delegation_checks` 为 `written-contract-mandate-v1`、`written-contract-mandate-v2` 或 `written-contract-mandate-v3`，涉及代理签署的 H01 会给出 `delegations`。每项含 `side`（`buyer`、`seller` 或 `unassigned`）、签字栏字段 `signature_field`、签字栏可读内容 `agent`、委托书归属 `units`、`status`、`detail` 和 `evidence`。四个 ISO 日期字段 `signed_on`、`issued_on`、`valid_from`、`valid_until` 的未知值为 null。`graph.delegation_coverage.pages` 按原件页列出是否有可核原生文字层，以及尚未归入已核授权字段的行号和原文。图谱可用 `grant_principal`、`grant_counterparty` 关联采购主体，用 `buyer_grant_ref` 或 `seller_grant_ref` 核对委托书自己的 `grant_number`。

v2 中甲、乙方代理核查的 `agent_kind` 记录姓名栏判读类别。取值为 `named`（单个具名写法）、`role`（岗位或机构）、`joint`（多人）、`redacted`（隐名）或 `unclear`（待核）。`graph.delegation_coverage.agent_holds` 中的每一项记录委托书受托人栏的 `fact`、`field`、`unit`、`doc`、`page`、`value` 和待核原因 `kind`。相应的 `unresolved_grant_agent` 关系从单据指向本页事实，只能据此追溯原文。旧版若曾凭这些记载核准代理签约，再次提交通过决定时返回 409 并提示重审。

v3 另在 `graph.delegation_coverage.signer_holds` 登记待核的合同签字栏。两类登记均有 `lines`，其中的 `line` 是原页文字层的一基行号，`quote` 含原有姓名间隔。多个印刷行在去除空白后相同时，附上全部匹配行。影像没有原生行时该数组为空。`joint` 表示须核对是否多人，`agent` 中的连写内容须结合登记原文解释。旧版已经据此核准书面授权时，签收通过会重新检查所引原页。

当 `policy.quality_number_classification` 为 `printed-quality-number-v1` 时，按原页标签改归的编号事实带有 `origin: "printed_quality_number"`。`field` 是核对后的分类，`model_field` 保留初次分类，`value` 和 `quote` 保留当时抄录。按 `doc` 和 `page` 找到 `calls.pages[].check`，事实编号末尾 `f` 后的数字及 `classification_index` 分别对应原分类和印刷标签的候选项。两项的具体输入在 `input`，判断在 `output.checks`。底稿支持按 `?rev=版本号&fact=事实编号` 定位页图。

`policy.quality_references` 为 `quality-reference-visibility-v1` 时，`graph.quality_references.holds` 记录需补全的验收、整改或缺陷编号。每项含原观察 `fact`、字段名 `field`、原始取值、页码及资料归属，可定位行在 `lines` 中，图像页上的相关读图引文在 `observations` 中。对应图谱边的类型带 `incomplete_` 前缀，直接连到本页事实。若旧版的缺陷关闭依赖这种部分编号，签收通过接口返回 409，说明需要重审。

| 请求 | 作用 |
| --- | --- |
| `GET /api/health` | 服务状态，`audit` 中提供审计服务商、模型、业务范围及页数限制。兼容字段 `mode` 指旧版文本审核模式 |
| `GET /api/controls` | 采购及差旅程序编号、规则版本、适用背景与来源 |
| `POST /api/cases` | multipart 表单，`title` 和一个或多个同名 `files` 字段，返回 HTTP 202 和 `id` |
| `GET /api/cases` | 台账，含处理进度、建议、底稿版本和人工决定 |
| `GET /api/cases/{id}` | 原件清单、阶段、百分比、逐页进度 `page_progress`、事件、版本和验收历史 |
| `GET /api/cases/{id}/reports/{rev}` | 特定版本的完整底稿、生成时间及摘要 |
| `POST /api/cases/{id}/reports/{rev}/replay` | 用服务端可信版本库复算指定版的检查程序和专家追加程序。请求可为空或 `{}` |
| `GET /api/cases/{id}/reports/{rev}/bundle` | 下载该版本原件、页图、文字层、底稿与导出时的日志 ZIP |
| `GET /api/cases/{id}/reports/{rev}/methods/{name}` | 阅读该版本配套的程序源码，文件名取自底稿中的 `policy.code_sha256`。保存了源码快照的版本可用 |
| `GET /api/cases/{id}/documents/{doc}/original` | 下载原始文件 |
| `GET /api/cases/{id}/documents/{doc}/pages/{page}` | 查看模型读取的页图，页码从 1 开始 |
| `GET /api/cases/{id}/documents/{doc}/pages/{page}/thumbnail` | 从校验过的页图按比例生成 JPEG 缩略图，宽不超过 180 像素，高不超过 224 像素 |
| `POST /api/cases/{id}/retry` | 中断任务从已保存的检查点继续 |
| `POST /api/cases/{id}/rerun` | 提交当前 `rev`，沿用已保存的视觉提取重新执行审计，生成新版 |
| `POST /api/cases/{id}/attest` | 对指定底稿中的若干观察确认或提出异议，生成新版 |
| `POST /api/cases/{id}/amend` | 根据指定原页更正已有候选或补录新字段，保留模型原值与人工取值 |
| `POST /api/cases/{id}/signoff` | 对当前底稿填写人工决定并归档 |

客户端可发送 `Idempotency-Key`（12 至 100 个字母、数字、下划线或短横线）。相同键与相同文件内容、顺序、文件名和任务名称复用原任务。内容变化时返回 409。

可选表单字段 `profile` 指定业务范围。默认 `cn-procurement-full-settlement/v1` 运行采购程序，`cn-travel-reimbursement/v1` 运行差旅全凭票报销程序，`cn-bank-contract-payment/v1` 核对一份合同及一张银行回单。不同业务范围具有独立的适用前提和底稿。

```sh
curl -F 'title=本月采购验收' -F 'files=@合同.docx' -F 'files=@发票.pdf' \
  -F 'files=@验收照片.jpg' http://127.0.0.1:8000/api/cases
```


## 明列的分期收票条件

策略字段 `invoice_receipt_conditions` 标识这项程序的版本。有相关约定时，`graph.invoice_receipt_sources.lines` 留存文件、逻辑资料、页码、文字行号、原文和对应事实编号。`stage_invoice_clause` 将条款连到原页。某行可直接来自原件文字层，此时 `facts` 可为空，页面按实际行号展示依据。

受约束的 H04 及已归入该期的 H05 返回 `invoice_receipt`。`scope_clear` 表示本程序已辨明条款及适用期次。`invoice` 记录票号、开票日和原行引用。`receipt` 记录登记票号、收票日、收票方签章及对应引文。读到的日期和票号也可能属于待核记录，读取时需同时检查各自的 `status`。影响收票认定的附注见 `qualifications`，实付时点取 H05 本身的状态。材料中另有合法发票、足额、期限等前提，或票种及收票途径超出已支持的格式时，由审计员核查相应原件。[规则与适用范围](audit-method.md#合同约定收票后才支付某期款项)

## 逐页进度与资料预览

财务读取正式付款申请 `GET /api/cases/{id}` 时，新增的工作进度事件包含 `events[].run`。同一数据库事务记录目标版次 `target`、阶段 `stage`、百分比 `percent`，以及该步对应的 `doc`、`page`、`operation`。原件登记摘要为 `document_sha256`，已有页图时记录 `page_sha256`。属于整笔计算的步骤允许原件及页码为空。早期事件沿用原有字段。员工入口仅提供本人任务的进度。

| 用途 | 入口及行为 |
| --- | --- |
| 跟进费用 | `/workpaper/{id}?run=2&payrow=1&run_fee=payment/expense/1/2` 定位目标 R2 第一个收款人的第二条费用。R2 出具后转到正式版的规则栏目。付款行与费用可以省略 |
| 固定执行记录 | 追加 `run_event={seq}` 可回看当时的整笔执行记录。走查意见的 `context` 同时保存 `case_id`、`run`、`run_event` 与可选的 `payrow`、`run_fee`。服务端核对成员权限、案号、版次、事件及费用归属 |
| 对照当时原件 | 原件、页图和缩略图支持 `?run_event={seq}`。只接受该记录实际指向的原件或页码。无留存摘要时返回 404，当前原件登记摘要或页图与当时不符时返回 409。完整下载会验证文件字节 |
| 重试一次中断 | `POST /api/cases/{id}/retry` 接受 JSON `{"rev":1,"failure":42}`，其中 `rev` 为已出具版次，首版质检填 0，`failure` 是本次中断的事件序号。队列变化或发生新的中断时返回 409。空请求和 `{}` 兼容已有客户端 |

企业工作区使用 `/w/{workspace}/workpaper/{id}` 与 `/api/w/{workspace}/cases/{id}`。执行记录入口与已出具底稿的 `rev` 参数互斥。费用定位只影响财务查看的范围，事件中的阶段和进度始终对应整笔付款。

`GET /api/ready` 是公开的就绪探测接口。任务线程运行且数据库可读时，响应为 `{"status":"ready","mode":"local"}` 或企业模式 `saas`。未就绪时返回 HTTP 503，`component` 为 `worker`、`database` 或 `database_write`。后者表明任务线程遇到数据库写锁，正在原事务开始或提交的位置等待。前台操作遇到持续写入占用时会返回 503，调用方可在解除占用后重试。在排队或处理中的任务详情内，`waiting_for_database: true` 用于显示这个等待状态。

任务详情的 `page_progress.counts` 分别给出已分页 `prepared`、已提取 `read`、已有视觉复检记录 `checked` 的页数。三项分别计数，已复检页也计入已提取页。`documents` 以原件编号列出页码及最近保存的状态，`invalid` 表示提取记录需要检查。`activity` 提供当前处理或中断位置的原件、页码及步骤，队列中、已完成及整案处理阶段可为空。完成视觉复检的页仍可能有待人工确认的字段。

专家模型已经返回且响应已保存、底稿尚待生成时，`page_progress.expert` 提供目标底稿版本 `target_rev` 与保存时间 `saved_at`。写入响应的同时，工作台进度更新为 96%。恢复后若同案同版的完整请求与原记录相符，系统标记 97% 并沿用原响应。底稿成功提交时清理临时响应，完整专家执行记录进入该版底稿。

原件下载和页图预览在响应前核对 SHA-256。请求支持 ETag、HEAD 和字节范围。审计人员或管理员可加 `?rev=版本号`，同时校验所选底稿及其图谱中的来源摘要，底稿引用默认使用这个入口。员工可从本人任务读取已登记的当前原件和页图。已登记的文件缺失或内容与相应摘要不符时返回 409。

缩略图沿用页图的企业权限、版本和来源摘要检查，响应标明 `Cache-Control: no-store`。缩图只用于选页，签收和字段核验使用完整页图。企业端在 `/api/w/{workspace}/cases/...` 下使用同一接口。

## 复算历史底稿

审计岗可从独立网址 `/workpaper/{id}?rev={版本}&view=replay` 打开复算入口，企业访问沿用 `/w/{企业编号}` 前缀。复算接口遵循企业权限与 CSRF 校验，只读取所选版本。每次都从服务器读取底稿并校验其 SHA-256。

`state=verified` 表示逐项发现、引文编号、算式及整案建议均与当时的图谱和专家建议复算一致。`mismatch` 表示已找到对应规则，但数据或输出无法对齐。`unavailable` 会说明缺少源码摘要、发布历史无匹配或本机依赖不可用等原因。已完成的三种结果均返回 HTTP 200。响应包含底稿版本、摘要、时间和规则集版本，有可运行代码时还包括匹配提交 `commit`、受信发布历史的起点 `trusted_tip` 及各依赖的 SHA-256。复算一致时另含发现数、整案建议、`findings_sha256` 和 `result_sha256`。

匹配使用同一个本地 Git 提交里规则及其递归导入的项目源码。仅匹配到相同版本号不足以执行。记录中的提交说明其中的规则源码与底稿相符。该提交可以晚于底稿出具。复算直接使用当时留存的模型建议作为输入。原件、页图和模型请求的一致性可随证据包离线校验。

## 核图与最终决定

初审或独立复核提交 `approve` 时，服务端在同一写事务内重新读取本企业与本案已核发票号码匹配的签收记录。当前规则中，新增、消失或改变的相同标识与归属待核记录会返回 409 和 `invoice_history`。同号但双方已核代码不同的新增记录保存在签收回执中，审计人员可直接签收当版。旧版仍按出具时的号码检索口径验收。其中 `count` 为变化的票号引文总数，`changes` 最多返回前八处，每处包含 `previous` 和 `current`。新增引用的 `previous` 为空，原引消失时 `current` 为空，有前后版本时两者均给出案件、版本、引文编号、原文和人工决定。此响应保留当前任务状态。初审可走原有重新审计接口，独立复核可在原转交版签收为退回。

核图请求使用 `application/json`。姓名与意见必填。决定可为 `confirm` 或 `dispute`，`facts` 取自当前版本的证据编号。

```json
{"rev":1,"reviewer":"演练人员","decision":"confirm","facts":["d01/p1/f3"],"note":"已对照合成原页的票号。"}
```

提交确认、更正或补录时，服务端重新读取所选字段的原件与页图，核对字节与当前底稿登记的 SHA-256。一次选中多页时，任一页缺失、内容变化，或核对期间有人签收该案，整次操作返回 409，不写入其中任何一项。所选字段不属于该底稿或页码时返回 400。对资料提出 `dispute` 仍可记录无法核实的原因。

新记录的 `source_check` 保存动作 `confirm`、`correct` 或 `add`，以及案件、底稿版本与摘要、文档编号、页码、原件与页图的 SHA-256 和 UTC 核对时间。新版底稿的字段通过 `attestation` 或 `amendment` 引用这项记录。ZIP 在 `field-checks/r{版本}/report.json` 保存所引旧底稿的原始字节，每个版本一份。操作针对导出版本时直接引用包内的 `report.json`。旧记录沿用其历史字段，只有实际执行过这项校验的操作才有 `source_check`。

当 `policy.invoice_sources` 为 `signed-invoice-v1` 时，每条 `graph.prior_invoices` 记录均含前案底稿摘要 `report_hash`、人工签收摘要 `signoff_hash`、原件和页图摘要。其 `source` 保存依据类别 `basis`、原文字层的 SHA-256、可定位的行号及签收时间。`native_line` 表示原生文字行匹配，`field_check` 表示带原件核对记录的人工确认。`historical_record` 和 `historical_confirmation` 分别表示旧版底稿的字段记录与旧版人工确认。

从规则版 `2026.12.05.10` 起，按费用行提单的 I02 在 `evidence` 中列出本版 F08 已核对票号、购销双方和项目的收款分配。费用与分配可同时引用同一项 I02。各项查验使用自己的 `invoice_lookup.candidates[].comparison`，完整标识相同、同号异代码和资料待核分别记录。查验范围为出具时本企业的已签收底稿。财务的核验记录与银行付款执行分别取证。

财务可通过 `GET /api/cases/<前案>/reports/<rev>/signed-decision?basis=<report_hash>&signoff=<signoff_hash>` 查看所引的人工决定。企业入口使用 `/api/w/<wid>/cases/…`。两项摘要对应同一版签收后，接口跳转到该版签收报告或底稿的验收意见。摘要不符返回 409。员工无法读取财务底稿，其他企业无法通过前案编号取得签收记录。

证据包的 `prior/{案件}/r{版本}/` 包含所据的 `report.json`、`signoff.json`、对应发票原件、页图和文字层。引用过人工核图或独立复核的版本还带有相应的来源底稿。旧包可按所记的证据格式校验。跨案付款检查也会核对所引人工字段的原件与页图。

最终决定的字段为 `rev`、`reviewer`、`decision`、`note`，决定可为 `approve`、`return` 或 `escalate`。已归档、正在重算或提交过期版本返回 409。下载及操作均以任务和版本为范围。错误响应采用 `{"error":"可读说明"}`。

采购、差旅签收通过时，服务在写入人工决定的同一事务内保存同票检索回执。审计人员读取签收版 `GET /reports/{rev}` 响应的 `invoice_approval` 可见当时的工作区、原查验版与摘要、签收版、签收时间、查询票号、原文字段及命中的前案版本。首版回执的 `outcome` 取 `matched`、`no_match` 或 `no_usable_number`。其中 `no_match` 限于本企业当时已签收的任务。提交复核的原版及独立复核签收版各有版本号。报告正文的 SHA-256 与验收前一致。

签收记录的 `invoice_check_hash` 固定 `approval/invoices.json` 的原始字节。回执的 `decision_sha256` 对应含案件、企业、标题、版本、签收人、决定、意见和时间的原始签收内容，计算时排除回执摘要本身。审计人员可在独立离线校验中重建票号与命中清单并核对人工意见。本版开始实际执行过签收的记录才会带回执。

更正或补录时提交 `rev`、`doc`、`page`、`field`、`quote`、`value`、`region`、`reviewer`、`note`。更正须携带本页的 `target` 证据编号，补录时设为 null。`field` 取自 `GET /api/controls` 的 `fields`，`region` 为 top、middle 或 bottom。新记录与该页 SHA-256 一起保存。

任务从 `queued`、`running` 进入 `ready`。人工通过或退回后的状态为 `closed`，提交复核后为 `in_review`，复核人签收后为 `closed`。`failed` 保留阶段、原因与已完成页面。同号核查可引用本工作区已签收或已转交复核的记录，另一笔全额付款检查只采用已通过的历史签收。旧原型的 `POST /api/reviews` 继续支持文本审核。

### 独立人工复核

审计岗从任务详情的 `referrals` 取得转交版本 `rev`、`report_hash` 和 `signoff_hash`。向 `POST /api/cases/{id}/peer-review` 提交这三个字段，以及 `decision`（`approve` 或 `return`）、`note` 和 `findings`（所核原版发现编号的非空数组）。企业入口使用同样的工作区前缀与 CSRF。企业模式从会话取得签收身份，复核人须为同企业中另一名审计人员或管理员。本机模式填写 `reviewer`，以姓名区分两次演练签收。

成功返回 HTTP 200 和复核签收版 `rev`。相同签收请求重试可取回同一版本，另一人已签收、摘要变化或付款依据过期返回 409。首次转交版仍可按原版本号访问。新版本 `peer_review` 记录两次签收与所据发现，证据包的 `review/source-report.json` 保存当时的原始字节，`review/referral.json` 保存转交记录。旧版已提交复核的任务升级后进入待复核队列，`origin=migration` 表示在升级时建立了两项摘要。

财务在 `GET /api/cases/{id}/reports/{rev}/peer-return-items?basis={report_hash}` 预览可发给提单人的事项。每项关联一条费用下的一笔收款分配，包含补件要求和本案所引原件位置。适用范围与同版本初核退回一致。没有可引用的原件位置时，`sources` 为空。

退回时可在 `POST …/peer-review` 提交 `return_findings`，指定复核人选给员工的事项。F 类传检查编号，I02 逐笔传 `{finding, expense}`。复核人已核对的 `findings` 始终是互异的检查编号，须包含每个选中事项的编号。服务端按转交底稿重建费用、收款人、金额、材料要求和原文，在同一事务内保存复核签收版及清单摘要。带清单的签收版使用 `peer-review-v2`。省略该字段或提交空数组时，员工收到整单意见。历史签收继续保留原格式。

员工在自己的付款详情中读取 `decisions[].return_items`。所引页图使用 `documents/{doc}/pages/{page}?return_rev={签收版}&return_item={发现编号}&return_line={物理行号}`。补件底稿的 `supplement.peer_return_followup` 含转交版次及各项的新旧依据。无法唯一对应的分配标记为 `unmatched` 或 `ambiguous`，新底稿缺少对应检查时标记为 `unchecked`。

### 从退回版本提交补件

`POST /api/cases/{id}/supplements` 接受 multipart 表单。企业客户端使用相同的工作区前缀、CSRF 与提交编号。成功返回 HTTP 202 和新任务编号。

| 字段 | 含义 |
| --- | --- |
| `title`、`rev` | 新任务名称、前案最终退回的底稿版本。待验收、已通过、提交复核或版本过期时返回 409 |
| `retain` | 可重复，填写前案原件编号。新案按前案原件顺序复制这些文件并逐字节核验摘要 |
| `files` | 可重复，新增文件排在沿用文件之后。留空可只提交选定的原件，省略 `retain` 可整套替换 |
| `note`、`profile` | 选填补件说明。审计范围沿用前案，如填写 `profile` 必须一致 |

文件数、字节和页数限额适用于整个新案。任务详情的 `supplement_of`、`supplements` 提供可访问的前后关联。新底稿的 `supplement` 保存原签收版本、两项受理摘要、资料映射以及按程序编号比较的前后发现。独立网址 `/workpaper/{id}?rev=1&finding=B01-2` 可定位具体发现，企业网址带 `/w/{企业编号}` 前缀。归档签收意见和本案受理说明均可在证据包中离线核验。

### 付款底稿的历史核查

付款回单程序自规则集 `2026.11.24.1` 起，在报告的 `graph.payment_history` 中返回 UTC 检索时间 `as_of`、两类命中数 `counts.same/full` 和各自最近八份签收底稿 `matches`。每个命中都记录历史任务与版本、人工决定、签收时间、底稿及签收摘要，还包含可定位原页的字段引文。应结合 B06、B07 的状态读取计数。证据不足时对应程序为 `missing`。

提交付款任务的 `approve` 决定时，若出现新增的匹配归档，签收接口返回 HTTP 409。审计人员可基于当前版本请求 `rerun`，取得新版证据后再签收。原版本及当时的历史查询结果可继续读取。

自规则集 `2026.11.24.2` 起，有分期条款线索的底稿还提供 `graph.payment_history.installments`。其中 `count` 为同企业、同合同号与同收付双方已通过的历史任务数，`matches` 保存至多 32 份历史任务的版本、签收摘要、引用原文和取数。审核通过或独立复核通过前，会在同一写事务中重查历史列表。

`calculation.state` 为 `calculated` 时，`payments` 逐笔给出日期、完整流水、人民币元金额、原文字段及 `copies` 中的副本引用。`paid_total`、`contract_total` 和 `difference` 均为精确到分的十进制字符串，差额为累计减合同。遇到证据不足、记载冲突、命中过多时，分别返回 `missing`、`conflict`、`incomplete` 与原因，省略金额。证据包内的历史签收底稿、所引原件、页图和文字层可离线复查。

## 企业与工作台

企业登录流程及岗位权限见[企业工作区](saas.md)。下表的业务路径可接在本机 `/api` 或登录后的 `/api/w/{企业编号}` 之后。企业请求从 `GET /api/session` 获取会话信息，所有写请求携带 `X-CSRF-Token`。

| 路径 | 参数与返回 |
| --- | --- |
| `GET /inbox` | `q` 检索名称、提交人或任务编号，`title` 按任务名称做字面包含匹配。可组合 `object=all/payment/legacy`、`profile`、`status=all/processing/pending_review/returned/approved` 和 `verdict=reject/review/pass/pending`。默认 `view=list`，返回当前页的任务、队列计数、总数及页数。每笔任务的 `workflow_status` 为所属队列，`status` 保留具体执行状态。 |
| `GET /inbox?sort=title&dir=asc` | `sort` 可选 `title/status/verdict/created/updated`，`dir` 可选 `asc/desc`。时间默认从晚到早，其余默认正序。AI 建议正序从建议不通过排到建议通过，尚无建议的任务始终排在末尾。先按所选字段排序，再按任务编号稳定分页。 |
| `GET /inbox?time=created&from=2026-11-29&to=2026-11-29` | `from/to` 各自可省略，按北京时间包含起止日。`time=created/updated` 指定日期筛选字段，排序可以选另一列。日期格式错误、无效日期或起日迟于止日返回 400。 |
| `GET /inbox?view=board` | 返回 `counts`、`total` 和四个 `lanes`。每组含完整命中数 `total` 和按所选顺序排在最前的至多三项 `cases`，来自同一数据库读事务。取某组的完整台账时沿用检索条件并设置 `view=list&verdict=组名`。 |
| `GET /evidence` | `q`、`status=verified/pending/all`、`page`。返回本企业最新版本中命中的原文、证据编号、任务、文件、页码、核验状态及版本。需审计或管理权限 |

版本引用可使用 `/w/{企业编号}/workpaper/{任务编号}?rev=版本&fact=证据编号`，本机使用 `/workpaper/{任务编号}`。浏览器会进入对应工作区和原页，服务端按登录账号核验资料访问权限。

`counts.all` 等于四个审核状态之和，与台账使用相同的企业、人员和检索范围。`processing` 包含排队、执行中和中断待重试的任务。`pending_review` 包含等待首次签收和等待另一位审计员复核的任务，也收纳缺少本版明确决定的历史归档。`returned` 与 `approved` 取已归档任务当前版本的人工签收决定。历史客户端可继续查询 `active/ready/attention/in_review/closed/failed`。看板的 `lanes` 按 AI 建议分列。

规则集 `2026.11.24.6` 开始返回 `graph.invoice_identity`。图中 `invoice_identity` 节点代表已获同页证据支持的完整票据标识，`identified_invoice` 边的 `evidence` 可定位到号码和配套代码。单笔代码字段为 `invoice_code`，报销单同一行明列的组合为 `claim_full_ref`。原件只列短号或代码有异议时，可从 I01、T02、T03 的状态和引用查看补证原因。

`origin=printed_claim_pair` 的 `claim_full_ref` 保留 `model_field=claim_ref`。它记录模型逐字抄下代码和号码后，系统凭唯一可定位的原生文字行、明确印刷的组合标签及对应视觉复检作出的归类。离线校验会对照原始模型候选值、完整引文、标签与复检记录。

规则集 `2026.11.24.8` 将同号初筛与完整标识比对分别记录。每笔 I02 的 `invoice_lookup.number` 保留本案标识、代码与原文编号，`candidates` 逐条指向前案引文，分类为 `same`、`different`、`uncertain`。同一前案与本案多张票据的比对结果可以不同。完整前案清单在 `graph.prior_invoices`，每条含 `identity` 和 `code_evidence`，可定位签收时的原页。上版仅留存八位号码时，本版提示人工核对前案代码。

`invoice-approval-v2` 在 `screened` 留存签收时查看的全部同号引文，`matches` 仅列相同标识和判定依据不足的候选。`possible_match` 表示仅有待核候选，`insufficient_identity` 表示本案短号的代码待核。报告出具后新出现的排除项也能沿回执打开前案的代码原文。当前签收版导出的 ZIP 随附该次筛查直接引用的历史签收、底稿、原件、页图及文字层。离线工具能复核候选分类 和每个排除依据，检索范围以企业当时的数据库为准。

规则集 `2026.11.24.10` 起，`graph.number_masks.facts` 保留含明确遮盖符或尾号提示的已核引文、页码和可见原值。相应的 `incomplete_invoice_id`、`incomplete_claim_ref` 或 `incomplete_claim_full_ref` 边分别连回各自的观察记录。I02 的 `invoice_lookup.withheld` 列出本次无法作精确查重的发票字段。签收回执的 `withheld` 保留查验范围缺口，`incomplete_number` 表示本次有票号不全且没有相同或待判定的前案候选。

对于尚待签收、使用旧规则的底稿，若其中已核的遮盖号码仍以可精确匹配的票号进入图谱，初审或独立复核选择通过会返回 409。`incomplete_numbers` 包含原案件、版本、涉及字段的 `count` 及前八条 `facts`。每条含证据编号、实际可见值和页码。初审可在原对话框查看引文，保留原版后重新审计。独立复核人可选择退回补件。已签收的历史版本仍可导出并复算当时的结论。

## 付款原件核验与签收

付款案初审或独立复核选择通过时，服务核验本案原件及页图，并按底稿中所引历史版本检查前案的签收决定、逐字段引文、原件、相关页图和归档文字层。原件或页图缺失、文件摘要不符或核验期间文件发生变化会返回 409。响应中的 `payment_source` 提供工作区内的 `case_id`、`rev`、`doc`、文件名 `name`、`file`（`original` 或 `page`）及可定位的 `fact`。页图另含页码 `page`。工作台保留审计员已填的意见，可跳到对应版底稿。成功通过后执行记录的 `payment_sources` 事件列出核对的历史底稿数和文件数。

新版付款底稿的 `policy.payment_checks` 为 `payment-findings-v1`。底稿的 `graph.payment_history` 保存实际检索时点和前案版本。签收与离线核验会重新核对已列前案的签收时间、匹配类型、字段引文和分期金额。若前案引文缺项、发现的文字或金额与当版计算不符，或底稿总结与逐项发现矛盾，验收会返回 409。缺失的依据应通过重新审计或退回补件处理。

### 回单照片的流水展示说明

自规则 `2026.11.24.15` 起，`policy.payment_references` 与 `graph.transfer_references.format` 记为 `receipt-reference-v2`。受独立引文限定的流水在 `facts[].notes` 中返回说明字段编号、逐字引文和来源状态。`state=pending_note` 表示同页候选说明待核图，`state=partial` 表示已有来源支持部分展示。关系 `proposed_transfer_note`、`qualifies_transfer_ref` 均保留说明和流水两个证据编号。原生文字页的说明行仍可在 `lines` 中查看。

跨案分期核查在 `incomplete_references` 中携带相同的来源。系统按本次比较采用的规则阅读旧版原文，旧版证据包仍按出具时的规则复算。

### 整页流水核图

规则 `2026.11.24.16` 使用 `receipt-reference-v3`。照片、扫描页或无法逐字定位流水栏的混合 PDF，只有“已核对栏内字符”时会返回 `state=visibility_unchecked`。审计员可在现有的 `POST /attest` 请求中按已选字段分别登记展示范围。

```json
{
  "rev": 3,
  "reviewer": "水印样本校验",
  "decision": "confirm",
  "facts": ["d02/p1/f7"],
  "reference_visibility": {"d02/p1/f7": "complete"},
  "note": "对照本次水印原件的流水栏、备注与页脚，整页完整显示 0042。"
}
```

可选值为 `complete` 和 `partial`。省略这一字段表示只确认引文。同一请求内某项无效时会整批退回。只有所选的付款回单任务流水字段支持该意见。原生文字可精确定位、原件已变化、已登记的印刷限定位与完整意见冲突时，可根据接口返回原因处理。独立说明仍待核时，也需先处理说明。

流水字段的 `attestation.source_check.reference_visibility` 留存意见、字段编号、当时的取值和逐字引文。外层回执保存核图时的底稿、原件与页图摘要。人工确认部分展示时会返回 `reviewed_partial`，若另有印刷限定，底稿继续保留其逐行来源。引用历史回单时，证据包另附所引原页的核图登记摘录 `field-checks/reference-visibility.json`。

## 补充协议与验收标准

自规则 2026.11.24.25 起使用 `contract-performance-v7`。涉及补充协议的 H02 发现附有 `quality_change`。其中 `state` 可取 `applied`（本次终验适用变更后标准）、`original`（本次终验适用原标准）、`pending`（需人工核对）。`original_criterion`、`revised_criterion` 和 `applied_criterion` 分别记录原约定、新约定和本次实际采用的标准。待核的采用值为 `null`。

`buyer_sealed_on`、`seller_sealed_on`、`effective_on`、`accepted_on` 使用 ISO 日期或 `null`。`scope_clear` 记录已能确认变更只涉及验收标准。`units` 表示涉及变更的资料，`evidence` 指向字段或原页。图谱的 `quality_addenda` 保留原件中的变更线索、编号展示限制、协议各页的文字和版式覆盖情况，以及尚待核对的行号与引文。每期 H04 及每张回单 H05 单独出具状态。

下载证据包后，使用 `server/.venv/bin/python server/verify.py --rules-from-git main --render-addenda 证据包.zip` 可以从本地可信提交复算结论，并从提交的原合同、补充协议及本次终验所据资料重新分页，核对页图、文字、引文位置及版式。重新分页使用与该版底稿匹配的本机分页程序和依赖。常规包校验也可以直接用系统 Python 执行。

规则 2026.11.24.26 对已有文字定位的旧案按需补充版式记录。遇到补充协议线索时，使用原件重新分页，逐项比较旧页图摘要、文字及坐标，匹配后记录该页是否包含图片或批注。旧版原页无法重现时，相应补充协议继续要求人工通读。

## 合同约定的验收签认

自规则 `2026.11.24.27`，`policy.performance_checks` 为 `contract-performance-v8`，`policy.acceptance_authority` 为 `named-acceptance-signatures-v1`。当原件含有验收签认约定或身份待查的签字栏时，H02 的 `acceptance_authority` 保存合同要求、逐份记录和所据证据。

| 字段 | 含义 |
| --- | --- |
| `mode`、`required` | `single` 为一名指定人员，`joint` 为须共同签认的两人，`unresolved` 为约定待核。人员按条款原序排列。 |
| `applies_to` | `final` 为终验，`final_and_reinspection` 为终验及整改复验。约定范围未确定时为 null。 |
| `records[]` | 分别列出 `acceptance`、`reinspection` 原件的 `unit`、`date`、`status`、`detail`、`signed` 和 `evidence`。`missing_names` 表示尚缺独立核准签认的人，`other_names` 表示已核签字栏里约定以外的人。 |
| `clause_evidence`、`contract_evidence`、`evidence` | 对应签认约定、合同身份和生效时间、整体结论所引用的证据编号。 |

`graph.acceptance_authority_sources` 按原件及页码保留条款 `clauses`、签字行 `signatures`、覆盖页 `pages` 和影像线索 `visual_notes`。签字行记录精确原文、原生行号及 `confirmed`。一条 `named_acceptance_signature` 关系将该份合同的条款连到一个经独立核图并符合约定的签字栏。签认相符证明所列人员与条款对应，交付数量、质量、缺陷关闭及付款时点仍需分别核验。

本机通过决定会核对相关原件、页图、签认记录和来源。旧版曾给出终验相符并有未经检查的签认约定时，签收返回 409，请按当前规则重审。离线校验可用 `server/.venv/bin/python server/verify.py --rules-from-git main --render-performance 证据包.zip` 重新分页并复算指定版本的发现。

## 附加生效条件

自规则 `2026.11.24.30` 起，`policy.contract_effect` 为 `contract-effect-sources-v1`，履约程序为 `contract-performance-v11`。单合同的 H01 包含 `effect_review.conditions[]` 和 `mixed_pages[]`，分别列出有待核对的生效或状态记载，以及需要整页核图的合同页。每条记载都有 `doc`、`page`、`quote` 和 `facts`。原生文字可有 `line`，纯影像观察保留读图引用。

`graph.contract_effect_sources` 保留合同原件的页清单和候核引文。发现的 `evidence` 包含各合同页，可以复查模型遗漏的正文或页末条件。原版记录可继续查看。对曾判为签署与生效相符的旧底稿签收时，若查到当版未核的条件或版式，返回 HTTP 409 并提示使用现行规则重新审计。

## 分批验收与付款

规则 `2026.11.24.29` 沿用下述日期校验，并用 `contract-performance-v10` 核对合同分批条款。在有相应条款的案件，H02 的 `batch_acceptance` 给出 `independent`、`deemed_final`、`completion_on`、`rule_ref`、各批 `batches[]`、验收原件 `records[]` 及可能影响合同或付款的 `riders[]`。`completion_on` 仅在合同明确约定全部合格即终验且证据完整时写入日期。每批保留合同原文引用、约定数量单位及编号、状态、原因、关联验收单和证据范围。H04/H05 的 `stage.batch_index` 与 `stage.batch_date` 指向各自所据的批次及有据的合格日期。

分批程序最初的 `policy.delivery_batches` 标记为 `contract-delivery-batches-v1`，具名分批签认使用 v2。`graph.delivery_batch_sources` 保存分批线索、各页已覆盖范围、漏提的原行和影像观察。`delivery_batch_acceptance` 关系由交付批次条款指向验收范围，`batch_payment_basis` 由当期付款条款指向同一份验收记录。签收前及离线复算均核对这些关系和原文。证据包支持 `--render-performance` 从版本中的原件重现相关页图和条款版式。

## 质保金释放依据

规则 `2026.11.24.31` 使用 `policy.performance_checks=contract-performance-v12` 和 `policy.warranty_checks=contract-warranty-release-v1`。合同履约、采购及回单核对中，已识别的质保期次 H04 和对应成功回单 H05 附有 `warranty_check`。外层 `status` 还受签署、生效、验收及分期安排约束。

| 字段 | 含义 |
| --- | --- |
| `accepted_on`、`calendar_end`、`confirmed_on` | 经核对的合格终验或复验日、可复算的日历末日、已关联签认的期满记录日。缺证用 `null` |
| `period` | 原条款给出的单位、数量或固定日期，`unadjusted` 表示合同明确约定不顺延 |
| `requires_defect_clearance`、`defect_open` | 已定位的释放前提明确要求缺陷清结、确认单明确记载未解决问题。需结合 `status` 和原文判断 |
| `term_ref`、`condition_ref`、`confirmation_ref`、`defect_ref` | 指回原条款及确认记录的事实编号 |
| `identity_conflicts`、`problems`、`scope`、`evidence` | 所列主体或标的不一致的两端事实、待核原因、相关资料和引用 |

`graph.warranty_sources.pages` 记录合同、验收及期满确认原页的文字和影像覆盖，`lines` 保留日历口径、释放条件、确认及未核原文。原生文字可按 `doc/page/line` 定位，影像观察保留事实编号并可打开页图。`warranty_release_basis` 从已获支持的付款期次指向确认单原文。归档复算重读原页文字和关系，签收重新核验所据原件。旧底稿可按原版复算，旧正向结论遇到现行质保程序核不清的条款或记录时，签收返回 HTTP 409。

## 逐期付款时限与回单日期

规则 `2026.11.25.01` 的 `policy.performance_checks` 为 `contract-performance-v13`，`policy.payment_windows` 为 `phase-payment-window-v1`。遇到付款时限原文或相关页需核图时，H04 和已识别期次的 H05 可附 `payment_window`。H04 说明触发日期和该期付款条件，H05 核对某份回单的实际日期。各条发现的 `status` 和整案的 `result.verdict` 分别保存。

| 字段 | 含义 |
| --- | --- |
| `state` | `fixed` 表示可据约定计算末日，`nominal` 表示已算出顺延前的日历末日，`unresolved` 表示依据待核，`conflict` 表示原件日期冲突 |
| `terms` | 识别到的条款，包括 `basis`（固定日、自然日或工作日等，分别为 `fixed`、`calendar`、`working`）、期限及日历口径 |
| `term_ref`、`trigger_ref`、`trigger_on`、`calendar_end` | 合同付款条款与履约日期事实编号、起算日期、复算末日。缺少依据用 `null` |
| `lines`、`mixed_pages` | 相关原文及需要查看整页的材料。原文保留文件、页、可用行号、引文和事实编号，未被读成字段的原生文字也可定位 |
| `calendar_source`、`days` | 所用调休日历来源键及逐日的 `date`、`kind`、`counted`、累计 `total`。来源键指向 `policy.sources` 的年度通知 |
| H05 的 `paid_ref`、`paid_on`、`outcome`、`days_late` | 回单日期依据与取值。比较结果为 `within`、`early`、`late`、`same_day`、`extension_unknown` 或 `unresolved`。仅 `late` 给出晚于可核末日的自然日数 |

`graph.payment_window_sources` 逐页保存原件覆盖及付款时限原文。`payment_window_comparison` 关联付款期限条款与回单日期，两端均带证据编号。核验归档时可按当版方法重算全部日期和日历。提交通过决定时会重查相关原件，旧底稿曾判相符、现可定位到相冲突或待核的付款条件时返回 HTTP 409。

## 终验和复验保留意见

规则 `2026.11.25.02` 使用 `contract-performance-v14` 和 `policy.acceptance_reservations=acceptance-reservations-v1`。`graph.acceptance_reservation_sources.pages` 登记验收及复验原件的分册、资料、页号、文字层和整页版式。`lines` 保留 `doc`、`unit`、`page`、原生行号 `line`、逐字引文 `quote`、线索种类 `kind` 及观察编号 `facts`。原件有文字而模型未抽成字段时，行号仍可查。影像观察的行号为 `null`。每条 `acceptance_reservation` 边连接所属资料与对应原页。

在整体验收或复验程序中，H02 的 `acceptance_reservations` 包含本次所据的 `pages`、`lines` 和需要通读的 `mixed_pages`。`limited` 表示文字涉及验收范围限制，`unclear` 表示保留意见需解释。已知的超限或原验收失败仍可使 H02 为 `issue`。是否有材料支持某一期付款，由该期 H04 及实付 H05 分别说明。核验旧底稿可按当时规则重算。原先判定终验相符，现识别到保留意见或必须通读的影像时，提交通过决定返回 HTTP 409，提示重新审计。

## 履约日期核对

规则 `2026.11.24.28` 使用 `contract-performance-v9`。涉及日期疑点的 H01、H02 或 H05 附有 `date_checks[]`。每一项保存 `event`（`contract_period`、`acceptance`、`reinspection` 或 `payment`）、`status`（`risk` 或 `missing`）、案情说明 `detail` 和引用 `evidence`。原生日期的证据可定位到逐字引文和文字层原行，人工核图的日期可以回到其核图回执。H04 继承该期所据的签署、验收或质保条件。历史底稿保留当时的程序，申请签收时会重新检查原为相符的日期判断。

`--render-performance` 可从 v9 本案的合同、审批、验收、质保、回单等履约程序所据原件重现分页，同时校核文字、定位和版式。使用 `--rules-from-git main` 可按当时的程序重算各版结论。

### 质保金的案件提交时点

规则 `2026.11.25.28` 使用 `policy.warranty_checks=contract-warranty-release-v2`。当图谱有对应原页，`graph.warranty_as_of` 取自案件提交记录，按 UTC+8 转为自然日。H04 与匹配成功回单的 H05 共用 `warranty_check.at_submission`。其中 `as_of` 为该截止日，`future` 列出晚于截止日的 `accepted_on`、`calendar_end` 或 `confirmed_on`，`start_refs` 引用用于起算的终验或复验日期。`defects` 的 `listed_open`、`stated_clear`、`unverified` 分别表示原件列有未结问题、原件明确载明无未结、记录待核。

H05 的 `warranty_payment` 保留本笔回单列示的 `paid_on`、日期字段引用 `date_refs` 以及 `after_submission`。只有该日严格晚于截止日时才记为 `true`，同日付款仍独立核对履约前提。旧版归档沿用当时的程序。离线验包从案件提交记录复核截止日，重放时使用该版底稿的程序和原件。

### 质保维修工单与期满确认

规则 `2026.11.25.29` 使用 `contract-warranty-release-v3` 与提示词 `2026.11.25.17`。图谱按原页收录 `warranty_ticket` 文种和工单的六类字段，即编号、报修日、报修事项、状态、关闭日和采购方关闭签认。相关原页在 `graph.warranty_sources.pages` 含 `ticket` 标记，`ticket_line` 行记录物理文件、页、印刷行、原文、候选字段及引用。不具备完整文字层的工单保留页级复核入口。

出现工单时，相关 H04/H05 的 `warranty_check.tickets` 对每份原件保存 `unit`、`number`、`reported_on`、`closed_on`、`closed_by`、`printed_state`、`refs` 和 `evidence`。`state` 中 `closed` 表示所列具名关闭早于期满确认，`open` 表示原单列为待修，`late` 或 `same_day` 表示关闭晚于确认或同日。记录也可标记期间、编号、身份、整页范围、未来日期或关闭凭据待核。主体或标的不符时，`identity_conflicts` 引用双方原行。已逐项匹配且可核对状态的工单建立 `warranty_ticket_comparison` 边。只有整期条件相符时才建立 `warranty_release_basis` 边。

规则 `2026.11.26.01` 的 `contract-warranty-release-v4` 同时核查照片和扫描页。缺少抬头时，同页出现工单编号及状态、报修日期或事项，或者同页有工单状态、报修日期和报修事项三项时，可归入待核工单。程序核对候选类别、引文中的字段标签和值。对应物理页的 `image_ticket_refs` 列出参与识别的字段引用，同文件的封面仍可核对。影像单保持 `bounded=false` 与 `state=scope`。单项引文经人工核图后会有独立的原件和页图摘要回执，质保期付款条件仍需复核。旧版底稿继续使用当时的分类规则复算。

规则 `2026.11.27.07` 使用 `policy.warranty_checks = "contract-warranty-release-v5"`。出现候选确认单、合同和工单时，`graph.warranty_sources.register_pages[]` 按物理页保存 `doc`、`page`、`role`、`text_only`、`bounded` 和各具名栏位的事实 ID 列表 `refs`。同页完整印刷行按文字层摘要核对，栏位按页、行号和引文归属。现阶段的直接对照适用于单页专用合同、确认单及工单，附页、附注或归属疑点保留原版证据。

符合条件的每张工单产生一条 `H07`，状态为 `risk`。`finding.warranty_difference` 包含 `state="record_difference"`、`ticket_unit`、`release_unit`、`number`、`reported_on`、`confirmed_on` 和 `printed_state`。`refs` 的 `condition`、`confirmation`、`defects`、`ticket_id`、`reported_on`、`fault`、`ticket_state` 均指向本版 `graph.facts`，由事实的 `doc`、`page` 和 `source_line.number/text/rects` 打开原行。`warranty_record_difference` 边从 `refs.defects` 指向 `refs.ticket_state`，`evidence` 等于该 H07 的证据列表。清结期次、三份原件的身份、确认签认和各自页码均纳入本条发现的 `supports_result`。

H04/H05 继续返回原有的 `warranty_check` 和逐单期间状态。v3、v4 归档按出具时的方法复算。旧版签收重读原页，若现已能定位同一笔记载差异而旧版未揭示，则要求重审。已有同一工单、同一确认事实和具名比较边的未关闭风险可通过这项专项检查。

底稿固定入口 `/workpaper/{case_id}?rev={rev}&view=warranty-register&ticket={doc_id}` 选择该版的维修工单。省略 `ticket` 时打开清单的首选项。企业路径使用 `/w/{workspace_id}` 前缀。同一参数重复、工单编号格式有误或与其他视图混用时返回 HTTP 400。历史版本缺少这项对照或没有所选工单时，页面显示该版可查范围。[风扇工单 R11](http://127.0.0.1:8000/workpaper/920ea04963ef4f68905ff87533133fd4?rev=11&view=warranty-register&ticket=d01) · [探头工单 R11](http://127.0.0.1:8000/workpaper/920ea04963ef4f68905ff87533133fd4?rev=11&view=warranty-register&ticket=d03)

### 共同签认与实付日期

自规则 `2026.11.26.21` 起，`policy.acceptance_authority` 为 `named-acceptance-signatures-v2`。一份合同指定两人共同终验，且成功回单明确列示终验款期次时，H05 可包含 `signer_timing`。对象保存本笔回单、终验单、约定人名、已核图签字引用、各签认日期原行、付款日期原行、合同签认条款和期款条款的引用。`days` 为回单日减去最晚具名签认栏日期的自然日数。材料范围或日期归属待核时，`days` 和 `latest_on` 均为 `null`。

| 时序状态 | 审计员所见依据 |
| --- | --- |
| `before` | 回单早于最晚具名签认栏日期，列为风险并回查提前支付依据。 |
| `same_day` | 两者同日，需取得扣款与签认的时分。 |
| `after` | 回单晚于两栏所列日期。付款资格继续受合同效力、验收质量及其他前提约束。 |
| `incomplete` | 一人缺署、未核图、日期缺失、重复、有异议或无法逐人辨认，保留人工校验。 |
| `scope` | 合同、付款用途、终验范围、页内附注、合同变更或材料版式仍待核对。 |

每条日期候选行在 `graph.acceptance_authority_sources.dates` 中带有原文、页码、物理行号和图节点，未定位的观察保留空行号。离线校验复读归档文字层、比对原页摘要及关系，并按照签发时的规则重算。历史 v1 继续按原版回放。签收旧版时如发现提前付款，或原先通过而具名日期不足，会要求重新审计。

规则 `2026.11.26.22` 使用 `named-acceptance-signatures-v3`。模型可能将两条具名签认日期都归入验收主日期。H05 单独比较银行回单和这两条具名原行，H02 继续保留主日期歧义。v2 底稿保留签发时的判断。

规则 `2026.11.26.23` 使用 `named-acceptance-signatures-v4`。如模型把“某人签认日期”归成第三、第四个签字栏，时序程序按原页位置和完整栏名识别日期。这项判断要求两位约定人的实际签字栏各自有核图决定，并保留模型初次分类、补正和报告历史。

## 付款申请、银行受理与实际扣款

规则 `2026.11.26.25` 将 `policy.payment_execution` 固定为 `payment-execution-basis-v1`。当原页含付款申请或对扣款的明确限定时，`graph.payment_execution_sources.units[]` 按单据记下判断，并通过 `rows[]` 指向原文、页、物理行和观察。未定位的视觉观察保留空行号。定位使用该版 `calls.pages[].payment_execution_rects`。

| H05 的 execution_basis.state | 本笔付款的处理 |
| --- | --- |
| conflict | 同一份可逐行核验的回单同时列示成功和执行限定。列为风险，要求复核本笔扣款凭证。 |
| application | 已定位到付款申请或受理单。实际付款留待补证。 |
| limited | 已定位到对付款执行的限定。实际付款留待补证。 |
| review | 条件性说明、跨行限定、扫描件或原页归属尚待复核。 |

合同生效、验收质量和各期约定各有自己的判断。涉及受限付款的实际时点和分笔合计暂缓计算。单笔全额核对保留可独立查验的合同、账户和主体。新历史付款检索复读旧回单的归档文字层，签发时的证据和程序继续保留在原版底稿中。

规则 `2026.11.26.26` 将上述原行纳入人工通过前的原件校验。单独的付款申请也会核对原件、页图和证据版次，并在写入签收决定时再次核对。早于结论复算机制的银行底稿如记载受理限定，重新申请通过时也会提示重审。[核验记录](interaction-design/verification.md#扣款凭证的正文与页脚)

### 员工报销与财务审核

企业接口使用 `/api/w/<wid>`，本机演示使用 `/api`。企业写入带会话 CSRF 令牌。报销申请和财务操作支持 `Idempotency-Key`，同一账号使用同一编号重试可取回原结果。同一编号提交不同内容返回 409。

| 操作 | 路径 | 说明 |
| --- | --- | --- |
| 报销台账 | `GET /reimbursements/mine` 或 `/reimbursements/review` | 员工仅见本人，财务可按企业查看。支持 stage、q、page 和按状态计数 |
| 提交报销 | `POST /reimbursements/mine` | multipart 字段 title、department、lines 和一个或多个 files。每条费用填 description、spent_on、amount 和 evidence。新附件按上传顺序引用为 new/d01、new/d02 |
| 详情与原件 | `GET /reimbursements/<portal>/<id>` | v 可读取历史提交。原件在 documents 对应的 ref 地址，支持下载和摘要核验 |
| 补件重提 | `POST /reimbursements/mine/<id>/resubmit` | 退回后提供 version 和完整新表单，可追加 files、沿用旧 ref，note 可选 |
| 财务决定 | `POST /reimbursements/review/<id>/decision` | JSON 包含 version、action、note。return 须说明原因，approve 进入待付款，pay 须登记付款凭据号或备注 |
| 统一审核台账 | `GET /inbox?object=finance` | 列表合并付款和报销后排序、计数、分页。task_kind 为 reimbursement 时进入报销原单。按 AI 建议分组展示付款任务 |
| 本机调试身份 | `POST /api/local/review-identity` | role 为 auditor 或 admin。企业访问时不提供此接口 |

报销以人民币元填写，服务端按十进制汇总。付款登记记录实际经办人、时间和凭据说明。企业账号不能对自己的报销签字，即使该员工已调任财务或负责人。合同登记策略标识为 `contract-registration-pass/v1`，历史的人工签收依据仍可查阅。

财务详情的 `checks` 给出原件 SHA-256 比对结果，`checks_signed` 表示已经随本次签收存档。只有同企业、当前版本实际引用的已审核通过或已报销原件参与跨单比对。企业规则可在待审详情的 `available_rules` 中选取。提交决定时可带 `check_signature` 和 `rule: {id, revision}`。比对结果或所选规则已变更时返回 409。退回时可带从 1 开始的 `line`。处理记录包含所引规则快照与行号，详情的 `view_stage` 表示所阅版本当时的状态。PDF 凭证地址追加 `/pages/<页码>` 即可读取带原件摘要的物理页图。

#### 报销退回与补件对照

员工台账在当前仍待补件的报销行附带 `current_return`。其中 `line_no`、`expense` 是原费用行号及项目名，整单退回时两者为空。`note` 是该版本财务填写的退回意见。重提后该行回到待审核，原意见可在历史版本中读取。

补交表单可携带 `previous_lines`，值为与本次费用明细等长的 JSON 数组。每个位置填写该项在上版中的行号，从 1 开始，新项目填 `null`。例如 `[2,null]` 表示保留原费用 2 作为本次费用 1，并新增一条费用。每个上版行号只可使用一次，重复、越界或长度不符返回 400。同一幂等键重试时，行对应关系也参与内容核对。

员工与财务在第二次及以后的详情中可读取 `followup`，指定 `?v=` 可调阅当版。它对照上次财务退回的范围和本次员工提交。两次提交编号、摘要、原行和现行均可追溯。

| 字段 | 取值与含义 |
| --- | --- |
| `scope` | `expense` 对应到本次一条费用。`removed` 员工移除了该行。`whole` 上次按整单退回。`unknown` 旧客户端未记录该行的对应关系 |
| `previous`、`current` | 可确定的费用包括行号、项目、发生日期和金额。缺少对应项的一端为空 |
| `changed_fields` | 两次已对应费用在 `description`、`spent_on`、`amount` 上的差异 |
| `files` | 每项的 `ref`、`version`、`rows` 定位到相应版次和费用。`uploaded` 是新内容，`linked` 是本次关联的旧件，`same_bytes` 是新上传且与本单旧件 SHA-256 相同，`retained` 是沿用原引用，`unlinked` 可回看上版原引用。旧单缺少费用对应关系时，此表为空 |
| `previous_sha256`、`sha256` | 两次员工提交时保存的内容摘要，覆盖当时填写的费用、凭证关联、各自上传的文件摘要和补充说明。新表单也覆盖行对应关系 |

读取详情、继续补交以及财务决定时，服务端从首次提交起复算员工记录和逐行金额合计。即使当前使用的原件是更早上传的，也从其上传版次核对。记录缺失、重复或内容与摘要不符时返回 409。员工的付款进度取自对应版本的 `submit`、`resubmit`、`return`、`approve`、`pay` 事件。`pay` 留存的是财务登记人、时间和填写的回执号或备注。[报销界面与操作路径](interaction-design/README.md#报销退回后对照原费用与补交凭证)

#### 从员工首页查询本人付款待办

员工报销首页的 `GET …/reimbursements/mine` 在未搜索、状态为全部的第一页附带 `payment_returns` 和 `payment_supplements`。两个列表使用同一读事务，按当前公司和员工标识查询，各自每页三笔并返回 `total`、`page`、`page_size`、`pages` 和 `items`。

- `payment_returns` 按退回签收时间倒序展示待本人补交的付款，用 `return_page` 翻页。条目含单号、标题、版次、决定时间、整单留言、底稿摘要 `basis` 和签收摘要 `signoff`。签收时发给员工的事项以 `expense` 分配标识分组。`requirement_count` 为所选规则事项数，`allocation_count` 为涉及的分配数。`allocations` 最多预览两笔，各自带费用名称、收款人、申报金额和事项数。旧版单项退回沿用当时的分配标识。只有整单留言时，预览为空。原件和签收的完整要求由本人详情提供。归档核验失败时返回该条的 `unavailable: true`，其余待办仍可查阅。
- `payment_supplements` 按更新时间倒序展示本人每条补件链最新提交的付款，用 `supplement_page` 翻页。条目给出 `id`、`rev`、`status`、`progress` 和原退回的 `parent`、`parent_rev`、`parent_hash`、`signoff_hash`。已签收时附 `decision`，归档核验失败时标记 `unavailable`。本人补交后，原单从待补件列表移出。新单再次退回时，同时出现在补件进度和待办中。此时进度条目带本次退回的 `basis` 和 `signoff`，用于打开最新要求。财务签收通过在页面显示为「付款审核通过」。

员工可凭 `return_rev`、`return_basis`、`return_signoff` 打开签收的退回要求，附上 `return_expense` 可定位到其中一笔分配。本机通过 `/app#employee/case/<id>?…` 进入，企业稳定地址为 `/w/<wid>/workpaper/<id>?…`。员工详情按身份鉴权，页面核对版次、两项摘要和签收分配后定位。财务转交第二人复核的内部说明仅供审核端查阅。

本机的个人付款台账在 `/app#employee/my-payments`。个人付款 API 使用 `/api/employee` 前缀，沿用报销入口的 HTTP-only 员工身份 Cookie，支持付款提交、本人清单、单据详情、原件及退回补件。本机不同浏览器即使显示相同的演示姓名，也以不同员工标识访问单据。旧数据按已存的提交人标识匹配。企业部署使用 `/api/w/<wid>` 和该公司的登录账号。

#### 报销凭证原页和票据选区

在凭证地址追加 `/pages/{页码}` 可读取 PDF、照片或 TIFF 扫描的正向页图。邮件或 ZIP 内的原页使用 `/members/{条目}/pages/{页码}`。页码从 1 开始，响应头 `X-Original-SHA256` 标识实际文件，`X-Page-SHA256` 标识本次 JPEG 字节，`X-Document-Pages` 给出总页数。单张 HEIC/HEIF 照片使用本机 macOS 图像转换组件。

财务退回时传入 `line` 和 `source`。例如 `{"document":"<批次>/d05","page":2,"page_sha256":"<页图摘要>","region":[5200,600,9750,9250]}`。成员附件另带 `part`。省略 `region` 即引用整页。矩形按正向页图的左、上、右、下各取 0 至 10000 的整数。服务端重新核对费用行、原件、页号和页图摘要，将原页 JPEG 与退回决定一并保存。选区另记实际像素边界和解码后 RGB 字节的 SHA-256。

读取签收页时带 `receipt=提交版次`、`row=费用行`、`basis=页图摘要` 及当时的 `region`。增加 `crop=1` 下载该区域的无损 PNG，并从 `X-Region-RGB-SHA256` 核对像素摘要。改用其他费用行或选框返回 404。原件、已存页图或签收像素校验失败返回 409。

#### 报销工作簿与退回依据

报销原件支持 XLSX、XLSM 和 XLS。在凭证地址追加 `/workbook?sheet=2&cell=C7` 读取工作表和单元格。数据工作表序号从 1 开始，默认位置为首表 A1。返回值包含原件 SHA-256、页签名称与可见性、当前位置附近的表格，以及所选单元格的完整读数。XLSX 和 XLSM 的公式正文与文件保存的缓存值分开返回。旧版 XLS 提供保存值。空白格的 `focus` 为 null，越出有记录区域返回 404，原件摘要不符返回 409。

财务退回时可在 `line` 之外提交 `source`，例如 `{"document":"<批次>/d03","sheet":2,"cell":"C7"}`。服务端校验该版本费用行与原件的关联，并从核验过的原件重新读取单元格。历史记录的 `source` 包含文件名、原件摘要、工作表名、坐标和签收读数。走查意见的上下文可记录 `version`、`row`、`source`、`sheet` 和 `cell` 来恢复同一位置。

#### 邮件和压缩包凭证

报销费用行也可关联原始 EML 或 ZIP。以下路径均接在该报销凭证 URL 之后，沿用本人或本企业财务的访问范围。条目用每一级原件内的序号定位。例如 `3.2` 表示邮件的第 3 项附件中，压缩包的第 2 个目录条目。即使文件同名，序号和各自的 SHA-256 仍可分别核对。

| 路径 | 可核对的内容 |
| --- | --- |
| `/package` | 邮件信头、正文与附件，或 ZIP 的原始目录 |
| `/package?part=1&line=42` | 第 1 项正文中第 42 行所在的段落、转文字方式、行数和文字摘要 |
| `/package?part=3.2` | 根原件摘要、所选条目及逐级名称、序号、大小、字节摘要 |
| `/members/3.2` | 所选文件的解码或解压字节。响应头为 `X-Original-SHA256` 和 `X-Container-SHA256` |
| `/members/3.2/pages/2` | 阅读 PDF、多页扫描、Word 或 PowerPoint 附件第 2 页，返回页图和附件摘要 |
| `/members/3.3/workbook?sheet=2&cell=C7` | 若条目是 Excel，返回附件所载工作表、单元格、原公式与保存值 |

退回意见可引用整份附件 `{"document":"<批次>/d04","part":"3.2"}`、邮件正文行 `{"document":"<批次>/d04","part":"1","body_line":2}`，或包内工作簿 `{"document":"<批次>/d04","part":"3.3","sheet":2,"cell":"C7"}`。财务签收时服务端重新核对原始字节，保留所引条目链及当时的引文或单元格读数。旧版退回意见按各自签收时保存的字段展示。

在线目录支持最多 400 个条目，按需读取最多三级成员，单项上限 16 MiB。ZIP 的存储和 Deflate 条目可直接读取，加密条目及特殊压缩方式在目录内标明。纯文本正文按原字符集解码，HTML 正文以文字和行号展示，原始正文可下载。分段边界和邮件传输编码按 MIME 处理，转发邮件保留其内部信头折行和终止字节。[MIME 分段规范](https://www.rfc-editor.org/rfc/rfc2046.html#section-5.1.1)

#### 报销单中的 Word 条款与 PowerPoint 原页

报销单接受 DOC、DOCX、PPT 和 PPTX。对已授权的原件或邮件、ZIP 成员调用 `GET …/pages/<page>`，服务端使用本机 LibreOffice 排版。响应主体是所选页的 JPEG。`X-Original-SHA256` 对应上传文件或所选附件的原始字节，`X-Page-SHA256` 对应返回的页图。

`X-Office-Page` 为 JSON，`kind` 取 `word` 或 `slides`。Word 的 `reviews` 可标明原件含批注、正文含修订或两者兼有。幻灯片的 `visibility` 取 `shown`、`hidden` 或 `unknown`。旧版二进制格式用 `unknown` 表示需要核对原件。PPTX 按源文件的幻灯片清单排序，页数含隐藏页。备注页不计入页数。Word 页码以本机排版为准。单份 Office 原件最多预览 500 页。[格式依据与导出参数](../3rd/word-acceptance-review.md#报销凭证中的验收演示文稿)

带 `?basis=<页图摘要>&text=1` 可取回页内原文及在正向页图上的万分比坐标。响应同时给出文件、页图与文字定位的摘要。文字定位仅列出排版文字层中能在简单页面上唯一定位到单个文本框的原行。其余内容可以在页图上手动框选。财务沿用 `document`、可选的 `part`、`page`、`page_sha256` 和可选的 `region` 签收。服务端自行生成落在该唯一选区的 `visual.printed_text` 及 `visual.office`。员工可在同一费用行的 `receipt` 版次取回已归档的页图、选区和文字定位，即使本机随后更换字体或排版组件。

## 付款费用的服务期间

付款提单的 `recipients[].expenses[]` 可选填 `service_start`、`service_end`，采用 `YYYY-MM-DD`。例如安装费可填 `{"description":"安装费","amount":"1200.00","service_start":"2027-10-01","service_end":"2027-11-01"}`。任一端有值即触发该项费用的 F10。只填一端会保留申报值并出具待补证结果。日期不存在或止日早于起日时，提单返回 400。整单的 `application.period_start` 和 `application.period_end` 仍供 F06 核对票面费用发生日。

自 `2026.12.04.01` 起，F10 用付款主体、收款人及该行的合同编号定位原件，在含首尾日的区间内逐项比较。原件同时列明服务周期和合同有效期时，申报必须落在两者内。多份同号同双方的合同、相互冲突的读数、续期或终止条件、可能适用的补充协议以及未读全的影像会进入人工核对。签署日单独不足以确定整个合同期间。

在该版 `findings[].service_period` 中，`expense` 是费用键，`start` 和 `end` 是提单日期，`contract` 是唯一匹配的原件或合订材料章节。缺失值为 `null`。`ranges[]` 的 `kind` 分为 `service` 和 `validity`，每组包含起止日及字段引用。两方端点齐全且超界时，`days_before` 或 `days_after` 给出起日提前或止日延后的自然日数。`holds[]` 给出待核原因、原件或提单引用，有可逐行核验的条款时还给出 `lines[].{doc,page,line,quote}`。合同原页与文字摘要保存在 `graph.payment_service_period_sources`。可能涉及期间的未分类附件标记为 `unclassified` 并交人工判断。审核报告及离线包沿用本版提单和证据，未填服务期的历史费用沿用原版检查。

续期等待核条款的原行链接携带 `rev`、`payrow`、`period_finding`、`walktab=report`、`walkdoc`、`walkpage` 与 `walkline`。例如 `period_finding=F10-13` 指向该版实际出具的发现。新标签页会核对收款人、费用、条款引文及所据原页，再打开这条原文。

## 计划付款日与合同期限

付款申请可填 `application.planned_on`，格式为 `YYYY-MM-DD`。自规则版 `2026.12.04.02` 起，一份填了计划付款日的申请会为每个收款行出具一项 F11。计划日由提单人填写，合同号与付款双方都来自该行对应的原件。例如同日计划付设备款和安装款，两位收款人的合同可以分别得出「计划晚一天」和「与截止日同日」。

`findings[].planned_date` 保存该版的申请、条款、计日过程和待核事项。

| 字段 | 含义 |
| --- | --- |
| `recipient`、`planned_on` | 本行收款人节点、原提单日期 |
| `contract`、`term` | 唯一匹配的合同或章节，以及期限原行。引文含文件、页、行及字段编号 |
| `base` | 相对期限的起算日期及原行。`supporting_refs` 可追至签认、验收结果或凭证确认状态 |
| `due_on`、`delta_days` | 有依据的最迟付款日及「计划日减最迟日」的自然日数，正数表示计划较晚 |
| `nominal_on`、`nominal_delta_days` | 未约定末日顺延口径时，按合同自然日数推算的日期及差额。计划超过推算末日时需财务确认顺延依据 |
| `days[]` | 使用工作日历时，逐日留存是否计入、当天类型和累计天数 |
| `holds[]` | 待核原因、涉及的证据和可定位的原行。尚不能确定的日期或差额取 `null` |

固定截止日直接读取合同。相对期限要求起算事件、天数和时间单位齐备。凭证确认须有同合同、同双方的确认单及已确认状态。生效、合格终验的起算分别引用本案的 H01、H02 核对结果。计划和起算事件同日时，须核实日内先后。分期归属不清、可能适用的补充协议、未辨明的附件或未读全的影像均列入待核。银行实际扣款日期保存在履约及回单检查中。

原约定采用国务院调休安排时，从起算日的次日逐天计数。目前归档的日历覆盖 2026 年，超出覆盖区间或未指定工作日历会提示补充依据。规则版和日历出处随底稿留存。[国务院办公厅 2026 年节假日安排](https://www.gov.cn/gongbao/2025/issue_12406/material/gwygb202532.pdf#page=19)

`graph.payment_planned_date_sources` 保存底稿所据原件、页图、文字摘要和定位。直接签收、提交复核、复核签收、导出及离线校验会按受理清单重新读取原件。历史底稿按出具时的规则版解释，签收记录保留原处理意见。

## 一笔付款的费用归类

从规则版 `2026.12.04.03` 起，`application.category` 是整单默认类别，`recipients[].expenses[].category` 可覆盖一条费用。已填写类别，或企业已发布非空归类表且提单含费用行时，F12 会检查该笔付款。从 `2026.12.04.04` 起，企业发布非空归类表后，即使整单均未拆分费用、也未申报类别，每个收款行仍会收到独立的待核提示。

财务从 `GET /api/w/<企业>/rules` 的 `expense_categories` 读取发布版。财务负责人调用 `PUT /api/w/<企业>/rules/expense-categories` 发布整张表。本机使用 `/api/rules` 前缀。以下请求以 V0 为基础，将两种票面项目归入不同费用类别。

```json
{
  "revision": 0,
  "entries": [
    {"item": "设备款", "category": "设备采购"},
    {"item": "安装费", "category": "安装服务"}
  ]
}
```

V0 表示尚未发布。已发布版本保留所属企业、发布人、时间、完整条目和摘要。旧版编辑遇到并发发布返回 409。单次最多 250 项，同一票面项目只能归入一种类别，发布空表可撤下全部映射。

底稿的 `graph.expense_category_policy` 保存出具时采用的企业版。`findings[].fee_category` 给出申报值、来自整单或本行、对应收款行及费用、匹配条目和所据原行或字段。票号、购销双方和项目原文须能对应。完整项目名称按首尾空白和全半角归一后精确匹配。项目归类相符为 `ok`，有效映射与申报不同为 `risk`，缺项、同名重复或归属不清为 `missing`。工作台和导出的报告可打开当版发票，证据包还带出具时的版本登记和复算源码。

## 读取某一版付款审核报告

`GET /api/cases/<case_id>/reports/<rev>/inspection-report?basis=<sha256>` 返回 HTML。企业版路径以 `/api/w/<wid>/cases/` 开头，同样校验工作区、单据和审核权限。摘要取自相同版次的底稿接口。传 `format=md` 可下载 UTF-8 Markdown。报告正文只使用出具时归档的付款申请、规则执行结果和来源引用。没有拆分费用的旧提单按原来的收款行呈现。

响应头 `X-Workpaper-Revision` 和 `X-Workpaper-SHA256` 标明底稿版次与摘要，`X-Content-SHA256` 校验返回正文的字节。无效或重复参数返回 400，所给摘要与底稿不一致返回 409。费用检查单独引用已绑定的发票原行、金额表头。合同及验收检查可引用所用字段与页码，只有原页定位足以核实时才附原行摘录。

质检链接使用 `/workpaper/<case_id>?rev=1&quality_tab=rules&payrow=2&quality_fee=payment%2Fexpense%2F2%2F1`。企业版在路径前加 `/w/<wid>`。`quality_tab` 支持 `attention`、`rules`、`guidance`，费用键必须属于同版同一收款行。报告章节链接单独使用 `rev`、`quality_report=<底稿摘要>` 和可选 `report_section`。章节名为 `report-outcome`、`report-fees`、`report-rules`、`report-originals`。走查记录沿用相同的质检范围或报告版本与章节。

### 读取财务签收版

付款底稿接口在已签收版本返回 `payment_signoff`，包括 `decision`、`sha256` 和 `sealed_reviews`。请求 `inspection-report` 时附加 `signoff=<签收摘要>` 取得签收版。可选 `check=<发现编号>` 令 HTML 直接展开该项。`format=md` 下载同版完整报告。`X-Signoff-SHA256` 与请求的签收凭据一致。未签收返回 404，签收摘要或归档原件不一致返回 409。

报告列出整笔决定、签收人和时间、每项已留存的复核记录，以及签收指定的补件费用和原件。第二人签收版还列出初核转交和第二人引用的检查。逐项记录封存于初核时，原票及选区链接返回实际取证的版次。早期签收若没有逐项记录摘要，仅展示能核验的整笔决定和原出具底稿。

`finance_rule_citations` 以发现编号为键，列出该项最近引用的企业规定编号、名称、版本、摘要、记录序号、引用人和累计引用次数。付款底稿和未分页、未筛选的 `review-log` 首屏提供此索引。按费用展开历史制度原文时使用归档记录的 `rule.basis`。同一收款人其他费用的引用独立保存。

工作台回访链接使用 `rev`、`quality_report` 和 `report_signoff`。定位到某项检查时可同时传 `report_section=report-rules` 和 `report_check`。财务和财务负责人有权在本企业查看、导出及提交这份报告的走查意见。

「原件与版本」提供同版证据包和可直接复制的离线命令。`server/verify.py --payment-report <底稿摘要> <签收摘要> <证据包.zip>` 对照归档底稿及唯一的财务签收记录，任一不符即校验失败。另加 `--rules-from-git HEAD` 可使用本地发布历史复算规则。下载的 Markdown 里也有相同的证据包链接和命令。

## 费用项目与合同交付范围

自规则版 `2026.12.04.05` 起，付款底稿为每条已填报费用出具独立的 F13。服务端以本费用的票号、购销双方与票面项目定位发票，以合同编号、付款主体及收款人定位合同。独立的范围附件需能逐字定位主合同所引的附件编号、附件所附的合同号及双方。合同登记状态和金额分别由其对应流程处理。

| F13 状态 | 交付依据 |
| --- | --- |
| `ok / included` | 归属明确的合同或附件逐字列入该票面项目 |
| `issue / excluded` | 条款逐字排除该项目 |
| `risk / conflict` | 同一项目同时被列入与排除 |
| `missing` | 项目未列明、仅有概括描述、条款带条件、影像待核、合同版本或附件归属待确定 |

`GET …/cases/<id>/reports/<rev>` 的 `delivery_sources` 以检查编号索引可定位的原行。每条保留费用键、收款行、来源种类、文件、页、行、引文、坐标和摘要。独立的 `review-sources` 接口也可取得这些凭证。走查和质检报告的原文链接同时携带 `rev`、`payrow`、`expense`、`expense_rule`、`walktab=report`、`walkdoc`、`walkpage`、`walkline` 和 `walkraw=delivery-scope/<doc>/p<页>/l<行>`。填写处理记录时按 `{expense,ref}` 引用已核对的行。

签收、退回及证据包导出时，服务端从受理原件重新生成页图、文字、坐标和逐项判断，再核对费用归属及人工核图日志。较早版次按当时的规则集复算。

## 费用验收与定向退回补件

规则版 `2026.12.04.06` 开始，付款有验收资料，或所据合同的结算条款提到验收时，每条已填费用可有独立的 F14。检查以合同号、付款方、收款方定位验收材料，以明确列出的项目定位费用。同页有多个项目时采用各自的结论。只有单一、明确的验收项目可以引用整单结论。

| F14 状态 | 原件依据 |
| --- | --- |
| `issue / failed` | 本费用对应的项目明确记载不合格、未通过或拒收 |
| `risk / partial`、`risk / conflict` | 部分验收、保留事项、版本或逐项结论冲突 |
| `missing / pending` | 项目行明列待验收、未验收或待复验 |
| `risk / table_unclear`、`risk / opinion` | 已找到项目，但表格版式或整体验收意见需要核图 |
| `missing / delivery`、`missing / confirmation` | 已完成、已交付、已签收，或印有合格但签认、日期或终验条件待核 |
| `missing` 的其他状态 | 原件、费用身份、项目归属或可读性仍待核实 |
| `ok / accepted` | 逐项合格、明确终验范围和日期、签认栏已经核图，且本合同及验收单对应的 H02 履约检查也已通过 |

`GET …/cases/<id>/reports/<rev>` 的 `acceptance_sources` 按检查编号提供费用、文件、页、行、引文、矩形以及原文件、页图和文字摘要。核对原行的链接沿用 F13 的版次和费用参数，`walkraw` 使用 `fee-acceptance/<doc>/p<页>/l<行>`。完整的可定位文字原件可逐项比对。扫描、覆盖层、归属不明、同合同同名项目或复验版本歧义保留人工核验。

财务可向 `POST …/cases/<id>/signoff` 提交 `decision=return`、人工意见及 `return_target`。必填的 `basis`、`expense`、`finding` 分别是底稿摘要、费用键、本项尚需补件的 F13 或 F14 检查。服务端从该版原件选出最多三处引文并随决定封存。F14 另可用 `entry` 或 `entries` 指定财务已经保存的验收选区。受理 API、工作台和证据包使用同一签收摘要。整单退回仍按原请求格式提交。

员工在自己的退回单据上能看到签收时指定的费用、金额和原件位置。`GET …/cases/<id>/documents/<doc>/pages/<page>?return_rev=<rev>&return_line=<line>` 核对单据权限、签收版次、指定原行及页图摘要后返回原页。补交后的底稿用 `supplement.expense_followup` 对照前案。付款方、收款人、合同号、费用名称、票号和已填服务期间均须对应。无票号时须有完整服务起止日。两边各有唯一对应费用且有新检查时返回 `matched`；其余情况分别返回 `unmatched`、`ambiguous` 或 `unchecked`。财务可从旧、新引用回访两张原页。证据包在 `supplement/review/entries.json` 留存前案签收时的处理记录，与单据和底稿一起校验。

从 `2026.12.04.09` 起，`graph.payment_fee_acceptance.format` 为 `payment-fee-acceptance/2`。表格的 `subject` 来源附 `table`，包含 `subject`、`result`、对应表头行号 `header` 及原件上存在的 `quantity`、`note`。同一费用的 `table_header` 来源提供完整表头引文和坐标。签收退回的 `return_target.sources[].section` 可为 `subject`（项目行）、`table_header`、`table_issue` 或 `table_opinion`。既有签收按出具时的版式复算。财务准备通过旧底稿时，若原件中另有旧版漏读的待复验、未通过或验收限制，需先重新出具。

自规则版 `2026.12.05.06` 起，批量付款使用 `payment-fee-acceptance/3`。联合验收表的 `subject.table` 在原表有相应列时还返回 `seller` 和 `contract_id`。F14 使用原件中的采购方、供应方、合同号和项目名定位分配，再与该收款资料已关联的合同核对。表中或抬头中的身份必须明确，两处都填写时须一致。供应方或合同号遮盖、同项目重复、原表栏位无法定位时，须人工核对。

唯一对应且写明「不合格」的分配得到 `issue / failed`，其检查编号列入 `expense_review.approval_holds`。即使发票金额相符，财务也须整单退回。员工收到的补件项带原费用、收款人及出具时的验收行。新单通过 `supplement.return_items_followup` 对照旧行与新行。新表写明「合格」后，签认、终验或履约依据有缺口时，F14 仍提示人工核实。历史签收可按出具版复算，旧版批量底稿在新签收时如发现先前漏读的未通过验收，需要重新出具。

规则版 `2026.12.05.07` 的批量付款使用 `payment-fee-acceptance/4`。联合验收表原页完整、采购方和费用项目可定位，且同一行的供应方、合同号中只有一项能与该分配明确对应时，F14 可返回 `fee_acceptance.identity_questions[]`。每项含原行 `row`、表头 `header`、待核字段 `field`（`contract_id` 或 `seller`）、申报值 `declared` 和印刷值 `printed`。对应的 `acceptance_sources` 将该行标为 `identity_row`。底稿、签收退回项和补件对照在该行的 `identity_question` 中保留原始位置和两种读数。财务可核对该行是否适用于本笔分配。只有归属和验收结果随后都查明，原行才能支持该分配的验收结论。

旧规则按出具版复算。准备通过旧版底稿时，若新版可从原来混在一起的记录中定位明确不合格的分配，签收接口会要求重新出具付款审核。

### 验收表与扫描件的财务核图

自 `2026.12.04.07` 起，财务可在 F14 下保存人工核图备注。以下路径前缀为 `…/cases/<id>/reports/<rev>`。请求通过所选底稿摘要 `basis`、检查号 `finding` 和费用键 `expense` 绑定具体版本，企业权限沿用付款底稿。

| 请求 | 返回结果 |
| --- | --- |
| `GET …/receipt-marks` | 候选验收原页。已知其他合同、付款方或收款方的单据排除。每页标明文件摘要、物理页图摘要及归属是否待人工核对。|
| `POST …/review-log` | 在既有 `action=note` 请求中增加 `visual`，含 `expense`、`doc`、`page`、`page_sha256`、`purpose` 和 `region`。返回已保存核图记录的 `receipt_entry`，同号重试可取回该记录。|
| `GET …/receipt-marks/<seq>` | 从归档原件和页图重新核对后返回记录、备注人与原图选区。附 `crop=1` 查看该处 PNG，附 `download=1` 下载。|

`region` 是归一到万分位的左、上、右、下四个整数字段，坐标相对正向完整页。用途 `item/result/date/signer/reservation` 分别对应项目与数量、验收结果、验收日期、签认位置及保留事项。程序只在完整可定位的文字页提供印字快捷定位。表头、项目、数量和结果须有逐行对齐的独立列框。手画扫描区域保存原始像素及财务填写的理由，机器检查保留出具时的结论。

退回时，`return_target.entry` 须属于同版、同费用及同一 F14。退回单所附 `observation` 留存财务备注、原页位置和裁取 RGB 的 SHA-256。员工在自己的单据通过 `…/documents/<doc>/pages/<page>?return_rev=<rev>&return_mark=<seq>` 查看签收时所指原页，可加 `crop=1` 或 `download=1`。员工补交材料后，匹配同一费用的财务底稿提供 `receipt_followup_marks`，列出本版最近三条核图备注供对照，完整记录仍在 `review-log`。导出证据包时会核对签收意见和原图像素。

### 多处退回及逐项补件

自 `2026.12.04.08` 起，一笔付款的一项费用可以在同一次退回中附上多处人工核图。财务在 `return_target.entries` 按勾选顺序提交至少两个互异的处理记录序号。每条都须是当前底稿、当前费用、同一 F14 下的核图记录。签收结果将相应记录封存为同顺序的 `observations`。单处沿用 `entry` 和 `observation`，两种请求格式互斥。员工查看原页时指定的 `return_mark` 必须已列入此次签收，即使其他核图位于同一页也执行这项校验。

员工调用 `POST …/cases/<前案>/supplements` 可在 multipart 表单的 `point_replies` 字段提交 JSON 数组。例如财务选了第 2 和第 5 条记录，员工可以分别指出补交的扫描件和沿用的合同。

```json
[
  {"entry":2,"note":"扫描件列出 9 个完成、3 个待整改。","attachment":{"doc":"d03","sha256":"<实际扫描件的 SHA-256>"}},
  {"entry":5,"note":"合同约定验收角色，授权凭证待补。","attachment":{"doc":"d02","sha256":"<沿用合同的 SHA-256>"}}
]
```

可以只回其中一项。每项至少有说明或一份对应资料，仅指文件时传空字符串 `note`。沿用和新上传的资料合计最多 12 份，整案最多 48 MiB。文件号按本次受理顺序分配，依次为按原顺序沿用的文件和本次上传的文件。受理事务核对原件摘要，按签收顺序保存回复，并用子单号、前案单号、前案签收摘要和逐项回复计算 `point_reply_hash`。员工查看已提交的子单时，详情中的 `submitted_questions` 列出当时签收的问题，`supplement_of.point_replies` 给出对应回复。

财务复查时在 `POST …/reports/<rev>/review-log` 的 `visual.return_entry` 指定前案签收问题。服务端要求子单能唯一对应原费用，并核对当前检查、原问题及所选页图。底稿响应的 `receipt_point_marks` 按前案问题序号返回本版对此处的最近一次复查。完整记录可在 `review-log` 翻页，普通验收核图仍可由 `receipt_followup_marks` 读取最近三条。归档校验会重建问题、答复、子单原件和核图的关联。F14 结论单独按资料计算。

## 从费用检查定位待核票号

`GET /api/cases/<id>/reports/<rev>/invoice-number-review` 接收三个必填查询参数。企业入口沿用 `/api/w/<wid>/cases/`，限该公司的财务与财务负责人访问。

| 参数 | 取值 |
| --- | --- |
| `basis` | 选定底稿的 SHA-256 |
| `expense` | 费用行，如 `payment/expense/1/2` |
| `finding` | 该费用行待补证的 F08 或 F12 检查编号。F12 同时要求这条费用的 F08 待补证 |

`kind=located` 返回提单号码 `declared`、出具时的模型候选 `candidate.id/value` 和原件 `source`。原件含发票名、文件编号、物理页、从 1 起算的行号、逐字引文、票面值和归一化行矩形，并附原件、页图和页文字摘要。前导零始终保留。此查询只读，不触发模型调用。号码有遮盖、附件归属待辨认、同票项目重名或缺少可核对的原行时，返回 `kind=manual` 与具体原因。错版摘要或原件完整性异常返回 409，费用与检查不对应返回 404。

在 `POST /api/cases/<id>/amend` 的常规核图请求中加入 `invoice_review` 对象，键为上述三个查询参数。服务端重新从该版定位原票，核对请求所指字段、页码、引文、取值和页内位置。提交事务再检查底稿、受理提单、发票原件、页图、文字和所选页的行坐标。成功返回 202，既有字段核图凭证与下一版底稿留存原候选、经办财务、核图意见及重算结果。

在新底稿中，已明确关联到本费用的单页文字范围附件可以随发票一同核验。服务端检查整份附件的标题、结构及编号，复算合同归属并重新核对全部受理原件。正文另有票号、未识读内容或归属有歧义时，返回人工查阅。

原行链接使用 `/workpaper/<id>?rev=…&invoice_finding=…&invoice_fee=…&invoice_basis=…&invoice_tab=…`。企业链接前置 `/w/<wid>`。走查意见可保存相同的版次、范围和栏目，打开时重新核对原行。

## 核对付款字段的更正记录

`GET /api/cases/<case_id>/reports/<rev>/field-history?basis=<底稿摘要>&fact=<字段引用>` 返回所选版次的字段读数。企业版沿用 `/api/w/<wid>/cases/` 和付款底稿的访问权限。

| `scope` | 返回范围 |
| --- | --- |
| 省略 | 整单内实际引用该字段的关联检查 |
| `payment/expense-line/2` | 员工提交的第 2 条费用下，实际引用该字段的分配检查及费用合计检查 |
| `payment/expense/2/1` | 第 2 个收款目的地下的第 1 笔分配。以 `fee.expense_line` 定位员工提交的费用，以 `fee.allocation` 定位该费用下的分配序号 |
| `payment/recipient/2` | 第 2 个收款目的地归属的检查及字段 |

申报了费用行时，`scope.label` 与 `fee.label` 使用申报顺序，例如「费用 2 · 现场服务费 / 分配 2 · 演练乙服务公司」。历史单仅记录收款行时沿用其收款行及行内费用序号。附件可同时供多项费用查阅，字段进入范围内的规则对照需要至少一版检查实际引用它。

`kind=verified` 时，`change.before` 为财务核图时的版次，`change.after` 为首次纳入该更正的下一版。两者均返回底稿摘要。`older_reading` 和 `newer_reading` 保留引文，人工补录的前值为 null。有原页文字定位时，`line` 给出行号。只有能与归档模型调用中的同页同项逐字核对的读数才标为 `origin=model`。`receipt` 给出核图时的文件及页图摘要。

`change.checks` 列出两版已出具的检查及各自的 `cites`。费用检查按同一份付款申请、同一费用键和规则配对。缺少唯一对应时保留单版引用。`signoff` 为所选版次另行留存的人工决定和理由，未签收时为 null。未经更正的旧版返回 `original`，缺少核图凭证的历史记录返回 `legacy`。参数有误返回 400，版次内没有该字段或所引范围内无法找到依据返回 404，摘要、日志或凭证相冲突返回 409。

工作台链接及走查记录使用 `rev`、`field_history`、`history_basis` 和可选的 `history_scope`。报告的 HTML 与 Markdown 均从「原件与版本」链接到相同底稿的更正记录。

## 在付款复核中引用企业规则

财务负责人在规则目录保存企业人工规则，或为系统检查编辑企业版说明。财务向 `POST …/cases/<case_id>/reports/<rev>/review-log` 提交处置记录时，可带 `"rule":{"id":"F09","revision":2}`。企业人工规则的编号为 `manual-<32位十六进制>`，也可用于整笔付款备注。企业版系统说明须与正在处理的检查编号一致。请求可同时引用该项检查已核对的 `sources`。

写入事务按付款所属企业读取指定版次的名称与原文，并与原件引用一同存入处置记录。规则已更新或删除时返回 409。重复提交同一编号、相同内容的已保存记录可取回原结果。返回的 `rule` 包含 `workspace`、`id`、`revision`、`name`、`basis` 和这些字段的 UTF-8 规范 JSON 的 `sha256`。通过或退回签收时，这份记录随 `review/entries.json` 留存，可在证据包中离线校验。较早签收且未引用企业规则的记录沿用原有格式。

## 从付款原页查询引用它的检查

`GET /api/cases/<case_id>/reports/<rev>/documents/<doc>/page-citations?basis=<底稿摘要>&page=<物理页>` 供财务和财务负责人使用。企业路径以 `/api/w/<wid>/cases/` 开头。打开页签时读取已出具的底稿和原件，无需重新调用模型。

`groups` 按费用及其收款分配、收款资料共用检查、整单检查组织。分配项包含费用序号、名称、收款人、分配金额和对应的费用键。每个 `sources` 条目代表一个物理行或整页，`uses` 列出实际引用该位置的检查 ID 及各自可打开的原文位置。同一行可同时用于项目核对和金额核对。日期待核条款通过 `period_finding` 链接打开。页级引用保留页号，可定位的文字行另带行号和原文。

`rev`、`basis` 标识当前查看的版本。二人复核签收的 `source_rev`、`source_basis` 标明实际出具检查的原底稿版本。接口核对申请所属工作区、原件与页图摘要，以及所列原文的归档文字和行号。参数错误返回 400，找不到该页返回 404，摘要或引文不一致返回 409。附件只出现在检索范围里时不会据此增加引文，合法原页的 `groups` 可以为空。

## 按归档版本读取付款附件文字稿

`GET /api/cases/<case_id>/reports/<rev>/documents/<doc>/transcript?basis=<底稿摘要>&page=<物理页>` 返回一页 JSON。企业版使用 `/api/w/<wid>/cases/` 前缀。调用者须有该工作区的付款审核权限。原件、页图、登记信息或归档文字层摘要不符时返回 409。页号或附件未列入该版时返回 404。

| 字段 | 出处与用途 |
| --- | --- |
| `source_sha256`、`page_sha256`、`text_sha256` | 版次固定的原文件、物理页图、文字层摘要。历史页缺少文字摘要时按可核验部分返回 |
| `lines`、`locations` | 已归档原生文字层的逐行文本，以及按 1 起算行号索引的归一化坐标。精确行框须由相同摘要的原件、页图和文字复现，或由同页留存的原文行记录支持。扫描及影像叠层返回空行列表 |
| `readings` | 同页归档模型初读中的字段、原始值及引文。`line` 只对应唯一整行匹配。每项 `support` 来自另一次调用中与原候选逐项相符的视觉复检，未能核对时返回 `null` |
| `changes` | 该版人工更正或补录的读数、审核人、理由、核对版次与记入版次。早期缺少核图凭证的登记注明 `legacy` |
| `response_id`、`check_response_id` | 留存的初读及视觉复检调用编号，可与归档记录对照 |

追加 `format=markdown` 读取本页 Markdown。仅传 `basis` 和 `download=1` 下载整份附件的所有归档页。导出包含底稿、原件和页图摘要。原文件名、模型引文、人工说明按字面文本输出。

工作台链接与走查记录使用 `rev`、`transcript_basis`、`transcript_doc`、`transcript_page`。可选的 `transcript_at` 用 `l5` 指原文第 5 行，用 `f8` 指初读第 8 项，用 `cf8` 指同一字段的人工更正。补录字段沿用归档编号。走查记录核对指定位置确实存在于该版。要保留返回的收款行和质检费用可带 `payrow`、`quality_tab`、`quality_fee`。这些参数保存阅读位置，费用的审核依据仍取自归档底稿。
