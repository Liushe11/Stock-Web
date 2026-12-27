// lib/themes.js
// 概念板块 = 一篮子代表性美股（等权指数）。想加/改板块，直接改这个文件：
//   { id: 英文id（不重复）, name: 显示名, symbols: [股票代码...] }
// 某个代码退市/改名拉不到数据时会被自动跳过，不影响整个板块。至少要有3只能拉到数据。
const THEMES = [
  { id: "drone", name: "无人机 Drones", symbols: ["AVAV", "KTOS", "RCAT", "ONDS", "AIRO", "UMAC", "DPRO", "PDYN"] },
  { id: "ai", name: "人工智能 AI", symbols: ["NVDA", "MSFT", "GOOGL", "META", "PLTR", "AMD", "AVGO", "ORCL"] },
  { id: "datacenter", name: "AI基建/数据中心 AI Infra", symbols: ["VRT", "ETN", "EQIX", "DLR", "ANET", "CRWV", "NBIS", "SMCI"] },
  { id: "robot", name: "机器人 Robotics", symbols: ["ISRG", "TER", "ROK", "SYM", "PATH", "SERV", "TSLA"] },
  { id: "autodrive", name: "智能驾驶 Autonomous", symbols: ["TSLA", "MBLY", "AEVA", "QCOM", "APTV", "PONY", "WRD", "UBER"] },
  { id: "nuclear", name: "核电/铀 Nuclear", symbols: ["CCJ", "OKLO", "SMR", "NNE", "LEU", "BWXT", "CEG", "VST", "UEC"] },
  { id: "rareearth", name: "稀土 Rare Earth", symbols: ["MP", "UUUU", "USAR", "CRML", "NB"] },
  { id: "quantum", name: "量子计算 Quantum", symbols: ["IONQ", "RGTI", "QBTS", "QUBT"] },
  { id: "space", name: "太空卫星 Space", symbols: ["RKLB", "ASTS", "LUNR", "PL", "RDW"] },
  { id: "defense", name: "国防军工 Defense", symbols: ["LMT", "RTX", "NOC", "GD", "LHX", "HII"] },
  { id: "crypto", name: "加密货币概念 Crypto Stocks", symbols: ["COIN", "MSTR", "MARA", "RIOT", "CLSK", "HOOD", "CIFR", "IREN"] },
  { id: "g5", name: "5G/通信 Telecom", symbols: ["QCOM", "ERIC", "NOK", "TMUS", "VZ", "T", "CSCO"] },
  { id: "cloud", name: "云计算/软件 Cloud & SaaS", symbols: ["CRM", "NOW", "SNOW", "DDOG", "NET", "MDB", "ZS"] },
  { id: "solar", name: "光伏/清洁能源 Solar", symbols: ["FSLR", "ENPH", "NXT", "RUN", "CSIQ", "SEDG"] },
  { id: "glp1", name: "减肥药 GLP-1", symbols: ["LLY", "NVO", "VKTX", "AMGN", "PFE"] },
  { id: "gold", name: "黄金矿业 Gold Miners", symbols: ["NEM", "AEM", "GOLD", "KGC", "WPM", "FNV"] },
  { id: "china", name: "中概股 China ADR", symbols: ["BABA", "PDD", "JD", "BIDU", "NIO", "LI", "XPEV"] },
];
module.exports = { THEMES };
