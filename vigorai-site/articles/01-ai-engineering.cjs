'use strict';

module.exports = [
  {
    slug: 'ai-coding-workflow-2026',
    category: 'ai-engineering',
    date: '2026-12-12',
    title: '2026 AI 编程助手实战工作流：从上下文管理到多 Agent 协作拆解',
    summary: '总结在真实生产代码库中使用 AI 编程助手的工程纪律：如何切分任务边界、避免上下文膨胀、用自动化测试兜底并控制多 Agent 并发成本。',
    sections: [
      {
        heading: '为什么把整个需求直接丢给 AI 往往会返工',
        html: `<p>很多团队在引入 AI 编程助手后，最先遇到的问题并不是“模型写不出代码”，而是<strong>需求颗粒度过大导致模型在错误假设上越走越远</strong>。当你一次性要求模型重构认证模块、修改数据库表结构并同步改前端页面时，模型必须在有限的上下文窗口内同时维护架构约束、历史兼容性和边缘报错处理，任何一个隐含前提没对齐，后面几百行代码都会跟着跑偏。</p>
<p>在真实工程实践里，把任务拆成“先查明现状 → 确认最小改动面 → 写失败单测 → 实现代码 → 跑回归验证”五个可观测阶段，返工率通常会显著下降。核心原则很简单：<strong>让模型在每一步只承担一个明确目标，并用可执行的命令输出替代口头确认</strong>。</p>`
      },
      {
        heading: '上下文管理的三条硬规则',
        html: `<p>上下文质量直接决定生成代码的准确度。与其把十几个无关文件塞进对话，不如遵循三条可落地的筛选策略：</p>
<ul>
  <li><strong>先定位再精读</strong>：优先用 <code>rg</code> 或 <code>grep</code> 锁定符号定义与调用点，再一次性读取完整的关联文件，避免碎片化地只看 20 行导致漏掉全局状态或中间件逻辑。</li>
  <li><strong>把项目约定固化进规则文件</strong>：将代码风格、禁止修改的敏感目录、测试命令和部署规范写入仓库根目录的规则文档，避免每次开新会话重复解释背景。</li>
  <li><strong>及时压缩或新开会话</strong>：当一个功能已经合并上线、准备切换到完全无关的模块时，果断新开会话或执行上下文压缩，防止旧报错日志污染新任务的推理。</li>
</ul>
<pre><code># 推荐的最小验证闭环示例
node --test tests/auth.test.cjs tests/store.test.cjs
git diff --stat
</code></pre>`
      },
      {
        heading: '什么时候值得启用多 Agent 并行，什么时候应该单 Agent',
        html: `<p>多 Agent 并行并非银弹。对于强耦合的核心状态机或数据库迁移脚本，多个并行实例同时改同一批文件只会制造合并冲突和不一致的接口假设。真正适合并行拆分的场景，是<strong>读多写少或目录天然隔离</strong>的工作：</p>
<table>
  <thead><tr><th>任务类型</th><th>推荐模式</th><th>原因说明</th></tr></thead>
  <tbody>
    <tr><td>全库安全审计、依赖核查、多模块文档整理</td><td>多 Agent 并行</td><td>输入互不干扰，可按目录分片并由汇总节点统一去重。</td></tr>
    <tr><td>核心接口重构、数据库 Schema 升级</td><td>单 Agent 顺序推进</td><td>需要单一上下文维护强一致事务与向后兼容约束。</td></tr>
    <tr><td>前端改版 + 真实浏览器回归验收</td><td>主控 + 浏览器子 Agent</td><td>代码改动与页面渲染/控制台报错检查解耦，避免主上下文被 DOM 快照塞满。</td></tr>
  </tbody>
</table>`
      },
      {
        heading: '先验证后交付：防止“看起来能跑”的幻觉',
        html: `<p>AI 助手最容易在环境细节上出错，例如误用不存在的 CLI 参数、忽略 Windows PowerShell 与 Bash 的转义差异，或在容器网络隔离环境下假定服务能直连外网。因此，交付前必须把验证结果拆成两类明确记录：</p>
<ol>
  <li><strong>已实测通过</strong>：列出实际跑过的单测命令、HTTP 状态码与日志摘要；前端改动必须在真实浏览器里核查布局与控制台报错。</li>
  <li><strong>未实测边界</strong>：诚实注明哪些路径受限于权限或外部依赖仅做了静态推论，把风险提前暴露在上线之前。</li>
</ol>`
      }
    ]
  },
  {
    slug: 'local-llm-ollama-guide',
    category: 'ai-engineering',
    date: '2026-12-10',
    title: '本地大模型部署指南：Ollama 量化选型、显存测算与上下文吞吐调优',
    summary: '拆解个人工作站与自托管服务器部署本地 LLM 的显存计算公式、GGUF Q4/Q8 量化权衡、KV Cache 占用与并发调优参数。',
    sections: [
      {
        heading: '本地部署前先算清两笔账：权重显存与 KV Cache',
        html: `<p>不少开发者在本地跑大模型时，只按“参数量 × 量化位数”估算显存，结果模型刚加载进去就发生 OOM，或者推理速度突然从 45 tokens/s 暴跌到 3 tokens/s。根本原因在于忽略了 <strong>KV Cache（键值缓存）</strong> 和激活显存的开销，而一旦显存溢出到系统内存（CPU Offload），PCIe 带宽会立刻成为瓶颈。</p>
<p>一个实用的粗算公式是：<code>总显存需求 ≈ 模型权重体积 + KV Cache + 0.8~1.5 GB 框架开销</code>。对于采用 GQA（Grouped-Query Attention）的现代 7B/8B/14B 模型，在 4K 上下文下 KV Cache 往往只需几百 MB，但如果你把 <code>num_ctx</code> 直接拉到 32K 或 64K，KV Cache 很容易额外吃掉 4~8 GB 显存。</p>`
      },
      {
        heading: 'Q4_K_M、Q5_K_M 与 Q8_0 量化如何取舍',
        html: `<p>在 GGUF 生态中，量化并不是越低越好。对于代码补全、JSON 结构化抽取这类对标点和符号极度敏感的任务，过度量化（如 Q2/Q3）会明显抬高语法错误率。下表整理了常见消费级显存档位的务实选型参考：</p>
<table>
  <thead><tr><th>可用显存</th><th>建议参数规模</th><th>推荐量化</th><th>典型适用场景</th></tr></thead>
  <tbody>
    <tr><td>8 GB</td><td>7B – 9B</td><td>Q4_K_M</td><td>日常问答、文本摘要、轻量脚本生成</td></tr>
    <tr><td>12 – 16 GB</td><td>12B – 14B</td><td>Q4_K_M / Q5_K_M</td><td>代码重构辅助、日志分析、长文本整理</td></tr>
    <tr><td>24 GB</td><td>27B – 32B</td><td>Q4_K_M</td><td>复杂逻辑推理、本地私密知识库 RAG</td></tr>
  </tbody>
</table>`
      },
      {
        heading: 'Ollama 生产级环境变量与并发控制',
        html: `<p>默认配置下，Ollama 为保守兼容桌面端，会在空闲 5 分钟后卸载模型且限制并发请求。如果你在局域网或内网服务器上为团队提供共享接口，建议在 systemd 服务单元中显式配置以下参数：</p>
<pre><code># /etc/systemd/system/ollama.service.d/override.conf
[Service]
Environment="OLLAMA_HOST=127.0.0.1:11434"
Environment="OLLAMA_NUM_PARALLEL=2"
Environment="OLLAMA_MAX_LOADED_MODELS=1"
Environment="OLLAMA_FLASH_ATTENTION=1"
Environment="OLLAMA_KV_CACHE_TYPE=q8_0"
Environment="OLLAMA_KEEP_ALIVE=30m"
</code></pre>
<p>其中 <code>OLLAMA_FLASH_ATTENTION=1</code> 搭配 <code>OLLAMA_KV_CACHE_TYPE=q8_0</code> 可在几乎不损失生成质量的前提下，把长上下文场景的 KV Cache 显存占用压缩近一半。同时务必绑定 <code>127.0.0.1</code> 并通过反向代理做鉴权，严禁把 11434 端口直接暴露到公网。</p>`
      },
      {
        heading: '如何用真实基准脚本验证本地吞吐',
        html: `<p>不要凭主观体感判断快慢。部署完成后，用固定提示词调用 Ollama 的 <code>/api/generate</code> 接口，重点观察响应 JSON 中的 <code>prompt_eval_duration</code>（首字前处理速度）与 <code>eval_duration</code>（生成速度）。如果发现首字延迟极高而生成速度正常，说明瓶颈在长上下文重复编码，应优先检查客户端是否正确复用了前缀提示词缓存。</p>`
      }
    ]
  },
  {
    slug: 'mcp-protocol-explained',
    category: 'ai-engineering',
    date: '2026-12-08',
    title: 'MCP（Model Context Protocol）协议原理解析与自建 Server 实战',
    summary: '深入讲解 MCP 的客户端-宿主-服务端通信架构、stdio 与 Streamable HTTP 传输差异，以及编写安全、可控工具接口的工程规范。',
    sections: [
      {
        heading: 'MCP 解决了 AI 应用集成里的什么痛点',
        html: `<p>在 MCP（Model Context Protocol）普及之前，每接一个新模型或 IDE，开发者都得把数据库查询、工单系统、内部文档检索等函数调用重新封装一遍，形成典型的 <code>M × N</code> 适配地狱。MCP 的核心思路很像语言服务器协议（LSP）：<strong>用统一的 JSON-RPC 2.0 协议把“上下文与工具提供方（Server）”和“模型宿主（Host/Client）”彻底解耦</strong>。</p>
<p>通过这份契约，任何实现 MCP Server 的内部服务只需要暴露三类标准原语：<code>Tools</code>（可执行动作）、<code>Resources</code>（只读数据资源）和 <code>Prompts</code>（复用提示词模板），就能被支持 MCP 的编辑器、CLI 与 Agent 框架即插即用。</p>`
      },
      {
        heading: 'stdio 与 Streamable HTTP 两种传输怎么选',
        html: `<p>自建 MCP Server 时，第一步是选定传输层，两者适用边界非常清晰：</p>
<ul>
  <li><strong>stdio（标准输入输出）</strong>：宿主直接把 Server 作为本地子进程拉起，通过 stdin/stdout 交换 JSON-RPC 报文。优势是零端口暴露、天然继承本机文件权限，非常适合个人开发机上的本地工具（如查本地 SQLite、操作 Git、调用本机浏览器）。注意绝对不要在 stdio Server 中用 <code>console.log()</code> 打印调试日志，所有日志必须输出到 <code>stderr</code>，否则会直接破坏协议帧。</li>
  <li><strong>Streamable HTTP</strong>：Server 作为独立网络服务运行，适合团队共享的远程知识库、云端运维接口或需要 OAuth/Bearer 令牌鉴权的场景。部署时必须配置严格的 Origin 校验与速率限制。</li>
</ul>`
      },
      {
        heading: '编写高可靠 MCP Tool 的四条设计准则',
        html: `<p>模型调用工具的成功率，一半取决于模型能力，另一半取决于你的 Schema 与返回体设计：</p>
<pre><code>// 清晰的 Tool Schema 示例（伪代码）
{
  name: "query_order_status",
  description: "按订单号查询只读状态与物流节点，不执行任何写操作。",
  inputSchema: {
    type: "object",
    properties: {
      orderId: { type: "string", pattern: "^ORD-[0-9]{8}$", description: "标准订单号" }
    },
    required: ["orderId"]
  }
}
</code></pre>
<ol>
  <li><strong>描述写明边界</strong>：明确告诉模型该工具是只读还是会修改状态，以及何时不该调用。</li>
  <li><strong>严格校验入参并限制返回体积</strong>：永远把模型传来的参数当成不可信输入；单次返回最好裁剪到核心字段，避免一次吐出几万行原始日志撑爆上下文。</li>
  <li><strong>错误信息可恢复</strong>：参数不合法时返回具体缺失字段和格式示例，让模型下一轮能自行修正，而不是只丢一个模糊的 <code>500 Internal Error</code>。</li>
  <li><strong>敏感凭据绝不进返回值</strong>：在 Server 内部完成令牌读取与签名，返回体中彻底脱敏。</li>
</ol>`
      },
      {
        heading: '安全隔离与最小权限落地建议',
        html: `<p>把工具交给 Agent 意味着扩大了执行面。上线团队级 MCP Server 时，建议为只读检索与写操作拆分成不同的 Server 实例或开启人工审批门槛；涉及 SQL 查询时优先使用预编译只读连接和表白名单，彻底杜绝通过提示词注入触发越权写入。</p>`
      }
    ]
  },
  {
    slug: 'api-gateway-rate-limit-design',
    category: 'ai-engineering',
    date: '2026-12-05',
    title: '多模型 AI API 网关架构：限流、熔断降级与 Token 成本监控实战',
    summary: '面向中小团队的自建 AI 网关设计指南：统一 OpenAI 兼容协议、按 Token 与并发双维度限流、上游 429 自动降级以及精准成本归因。',
    sections: [
      {
        heading: '为什么直接把上游 API Key 写进业务代码会失控',
        html: `<p>项目初期直接调用单一模型厂商的 SDK 非常顺手，但一旦业务增长到多个服务共用账号，问题很快会集中爆发：某条定时任务出现死循环一小时刷光月度预算、上游某个区域节点突发 <code>429 Too Many Requests</code> 或 <code>503</code> 导致全站功能不可用、事后对账根本分不清哪个接口消耗了最多的输出 Token。</p>
<p>在业务层与模型厂商之间架设一层轻量级 AI API 网关，是把“实验脚本”升级为“可控生产系统”的最小代价方案。</p>`
      },
      {
        heading: '按 RPM + TPM 双维度限流与流式响应处理',
        html: `<p>传统 Web 网关只按 QPS（每秒请求数）限流，但大模型请求差异极大：一个摘要请求可能消耗 500 Token，而一个长文档分析可能消耗 60,000 Token。因此 AI 网关需要同时维护两个滑动窗口或令牌桶：</p>
<ul>
  <li><strong>RPM（每分钟请求数）与并发上限</strong>：防止突发并发打满上游连接池。</li>
  <li><strong>TPM（每分钟 Token 数）与日预算上限</strong>：请求发出前先按输入字符估算预扣，待响应结束（含 SSE 流式输出的最后一个 usage chunk）后再按真实 <code>prompt_tokens + completion_tokens</code> 回补差额。</li>
</ul>
<pre><code>// 简化的熔断降级状态转移逻辑
上游返回 429 / 5xx / 首字超时(>15s)
  -> 标记该上游渠道进入 60s 冷却期
  -> 自动切换至同档位备用模型或备用密钥池
  -> 记录 fallback_reason 与真实耗时，触发告警阈值统计
</code></pre>`
      },
      {
        heading: '如何设计低延迟的观测与成本账单表',
        html: `<p>网关本身绝不能成为性能瓶颈，记录审计日志时应采用异步批量写入，避免同步阻塞 SSE 流式转发。每条请求只需落盘最关键的元数据：<code>request_id</code>、<code>tenant_id</code>、<code>model</code>、<code>provider</code>、<code>ttft_ms</code>（首字延迟）、<code>total_ms</code>、<code>input_tokens</code>、<code>output_tokens</code>、<code>estimated_cost_usd</code> 与 <code>status_code</code>。</p>
<p>有了这 10 个字段，每天只需一条简单的 SQL 聚合就能看清各业务线的单位调用成本和 P95 首字延迟，为后续“高频简单任务切轻量模型、复杂推理保留旗舰模型”的路由优化提供确凿依据。</p>`
      },
      {
        heading: '密钥安全与隐私合规底线',
        html: `<p>网关日志默认<strong>不要记录用户原始 Prompt 与模型回复正文</strong>，否则一旦日志泄露会直接暴露业务敏感数据。上游 API Key 应通过只读密钥文件或环境变量注入，网关对外只签发具备过期时间和独立额度的内部虚拟令牌，做到单点泄露可秒级吊销。</p>
<p>此外，建议为每个业务应用配置独立的日消费熔断阈值（Hard Cap）与 80% 预警 Webhook：当单日 Token 消耗触及红线时，网关自动对非核心离线任务返回 <code>429</code>，优先保住在线交互接口的可用性，彻底杜绝月底账单失控。</p>`
      }
    ]
  }
];
