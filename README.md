# 股票量价分析终端（Swing Trade 版）

基于 Weinstein 阶段理论 + Wyckoff 量价分析的美股分析工具。输入代码，服务器端实时抓取 Yahoo Finance 数据（近3年日线），按规则输出：价格位置、成交量与流动性、K线形态、趋势结构、支撑压力、Wyckoff阶段判断，以及明确的入场结论（买入/观望/回避 + 目标价 + 止损）。

数据在**服务器端**抓取（Next.js API Route），不受浏览器跨域限制，这也是它和之前的网页小工具（浏览器直接请求）根本不同、能真正工作的原因。

## 本地运行（可选，用来先看效果）

```bash
npm install
npm run dev部署到 Vercel

通过 GitHub 连接自动部署（推荐）：Vercel 项目 → Settings → Git → Connect Git Repository，选这个仓库即可，以后 push 自动部署。

使用

打开网址后，输入代码（如 AAPL、TSLA、NVDA）点击”分析”即可。会自动记住最近查过的代码。

数据说明

	•	数据源：Yahoo Finance（免费公开接口），无需 API Key
	•	延迟：通常几分钟到十几分钟不等（非逐笔实时），页面会显示”数据截至约 X 分钟前”
	•	历史数据：约3年日线，用于计算 MA50/MA150/MA200、52周高低点、多周期涨跌幅等长期趋势判断
	•	形态识别（VCP / Cup with Handle / 圆弧底 等）为算法近似，建议结合图表肉眼复核

预警提醒系统（可选，需要额外配置）

网站内置了一套自动扫描 + 邮件提醒功能，工作原理：

	1.	你把股票加入网站的”自选股”，所有代码会自动同步为服务器端的扫描列表
	2.	定时任务定期跑一遍扫描（读取每支股票的最新数据，检查经典买法/形态是否confirmed）
	3.	命中新信号时，记录进”预警提醒”区块，并（如果开启了）发邮件通知你

需要配置三样东西才能工作：

1. 数据库（Vercel Redis，免费）

Vercel 项目页 → Storage 标签 → Create Database → 选 Redis，跟随导向创建免费档位（30MB）。会自动把连接字符串注入项目环境变量（REDIS_URL），不需要手动配置。

2. 邮件服务（Resend，免费3000封/月）

	1.	去 resend.com 注册
	2.	API Keys → Create API Key，复制生成的 re_ 开头的 key
	3.	Vercel 项目 → Settings → Environment Variables，新增：
	•	RESEND_API_KEY = 刚才复制的 key
	4.	注意：免费档不验证自己域名的话，只能发到你注册 Resend 时用的那个邮箱地址（正好符合”发给自己”的需求）

3. 扫描密钥 + 外部定时任务（可选，用于提高扫描频率）

Vercel 免费版自带的定时任务最快只能一天一次（vercel.json 里已经配置了每天一次作为兜底，UTC 14:00，约等于美东上午9-10点）。如果想要更高频率（比如每15-30分钟扫一次），需要：

	1.	Vercel 项目 → Settings → Environment Variables，新增一个自己起的密钥：
	•	SCAN_SECRET = 一串随机字符串（自己想的，比如32位随机字符）
	2.	去 cron-job.org 注册（免费），创建一个新任务：
	•	URL: https://你的域名/api/cron/scan
	•	请求方式: GET
	•	请求头（Headers）加一条: Authorization: Bearer 你的SCAN_SECRET
	•	执行频率: 比如每15或30分钟一次

如果没配置这些，网站其他功能完全不受影响，“预警提醒”区块会提示”未配置数据库”，其余分析功能照常使用。

