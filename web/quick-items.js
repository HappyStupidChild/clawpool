'use strict';

// Use the same role gates as the target screen. Shortcuts open a view or
// an empty form. Never run a command, issue a credential or submit a task.
function quickFeatures(){
  const entries=[];
  function add(id,destination,title,subtitle,icon,aliases='',open){
    if(canOpen(destination.split('/')[0]))entries.push({id,destination,title,subtitle,icon,aliases,open});
  }
  function screen(id,subtitle,icon,aliases=''){
    add(id,id,moduleNavigation.title(id),subtitle,icon,aliases);
  }
  const employee=role()==='employee',staff=canOperate();
  if(isAdmin()){
    add('enroll','nodes','接入设备','添加 Mac，核对 Worker 入口','server','首次 注册 接入码 局域网 VPN 批量编号',()=>$('#addDevice').click());
    add('endpoints','nodes','接入地址','查看 Worker、手机管理和应用入口','plug','调度器 IP 网址 连接 手机地址 端口 域名 URL 证书 到期 换证 轮换 HTTPS 手机扫码 二维码',showEndpoints);
    screen('management','集中管理设备、服务和调度端','settingsGear','后台 设置 管理入口');
    if(pool.ha)add('mgAvailability','management/availability','调度主备','查看主调度端和备用节点的在线状态','server','主备 高可用 备用 HA');
    add('mgReliability','management','任务核查','业务编号、异常隔离、人工接管与补偿记录','events','可靠性 重试 超时 补传 防重');
    screen('openclaw','集群实例、运行模板和智能体迁移','ocIcon','OpenClaw 配置 管理 迁移 模型');
    add('mgHealing','management','自愈策略','配置受控重启、隔离、资源保护与诊断','server','恢复 自动 重启 网关 降载');
    add('mgVerification','management','集群核验','核对设备保存值、运行差异和变更记录','controls','设置生效 配置漂移 诊断');
    add('mgConfiguration','management','设备配置','管理模型、请求地址、密钥与 Mac 设置','settingsGear','OpenClaw API Key 供应商 渠道 Token 路由 轮换 临时防休眠');
    if(!pool.demo)add('mgOncall','management','值班助手','持续跟踪设备、接管告警、对话授权与操作','events','运维 巡检 记忆 自动 研判');
    if(!pool.demo)add('mgElastic','management','动态并发与资源画像','设备并发范围、资源样本与浏览器上限','controls','负载 容量 预测 桌面');
    add('mgDispatch','management','调度策略','调整负载阈值、并发保留比例和磁盘提醒','controls','高负载 CPU 内存 降载 资源紧张');
    add('mgStorage','management','存储配额','调整每个账号的资料和产出文件容量','file','知识库 额度 个人空间 容量');
    add('mgServices','management','服务体检','检查容器、自启和必需服务范围','events','Docker Redis Temporal 监控 服务管理');
    add('mgBackups','management','调度端备份','创建加密快照和验证备份','backupIcon','备份管理 数据库 校验');
    if(!pool.demo)add('mgRollouts','management','分阶段升级','软件清单、发布计划、健康观察与停止','updateIcon','灰度 试点 Worker OpenClaw Node RustDesk');
    add('mgVersions','management','版本与升级','检测和批量升级 Worker，核对 OpenClaw 升级授权','updateIcon','远程更新 WORKER_UPGRADES 授权');
    add('mgNotices','management','通知设置','配置关注、离线、审批与到期提醒','bell','通知管理 手机推送');
    screen('certificates','查看 Caddy 证书链、续签记录和异常告警','certShield','TLS HTTPS 叶证书 根证书 到期 9443');
    screen('coverage','移出影响评估，检查员工与应用授权','flow','备用 授权覆盖 停机 影响 岗位 暂停接单 维护检查');
  }
  if(staff&&!pool.demo)add('workerConsole','nodes','执行机控制台','在目标 Mac 打开本地配置界面','workerIcon',
    '执行端 被控端 Worker 设置 授权 图形界面 接单 自启 打开方式',()=>workerConsoleGuide());
  if(staff||employee){
    add('compose','jobs','新建任务','选择派单目标，填写指令','add','派单 模板 创建 提交 发送',()=>compose());
    add('drafts','jobs','我的草稿','继续编辑账号下保存的普通任务','file','草稿箱 继续编辑 跨设备',()=>{if(compose())personalDrafts.open();});
    add('schedules','jobs','定时派单','查看或安排周期任务','clock','日报 周报 计划 定时任务 每日',()=>openSchedules());
  }
  if(followAvailable())add('followNotices','following','手机提醒','设置关注任务的结果与异常提醒','bell',
    '关注提醒 任务提醒 任务通知 消息推送 ntfy',()=>$('#fwNotices')?.click());
  screen('skillMarket','搜索、审核并向智能体分发技能','plug','技能市场 安装 更新 回退 卸载 SKILL.md Skills');
  screen('staff','员工档案、工作时间、岗位、成果与评价','people','班次 绩效 领导 人员 批量创建 staff');
  screen('teams','管理团队成员、分工和协作约定','people','团队 协作 委派 teams');
  screen('teams/projects','按团队、发起人和状态筛选项目，核对进度与交付','flow','项目管理 看板 验收 退回 projects');
  screen('models','业务模型、密钥、路由与批量下发','usage','模型中心 供应商 额度 渠道 API models');
  screen('knowledge','知识检索、版本、引用与回答','file','知识库 OCR 资料 问答 文档同步');
  screen('drive','个人文件、部门与项目共享、版本和回收站','file','文件管理 文件夹 上传 下载 drive');
  screen('chat','查看与已授权智能体的全部会话','agentsIcon','智能体 对话 会话 单聊 chat');
  screen('chat/groups','查看群组或新建跨设备多人对话','people','群聊');
  screen('following','跨设备跟进个人任务状态','bell','任务关注 关注任务 状态变化 提醒 未读 新动态');
  screen('sent','找回自己提交的手动任务和任务编号','jobs','我的派单 个人标题 最近提交 发出 手动派单');
  screen('results','查找、收藏、复制和下载已完成的任务结果','file','执行结果 成果 产物 保存 收藏 下载 TXT');
  add('myArtifacts','results','我的产出文件','查找、下载、转交和移除任务文件','file','文件 存储 配额 交接 下载');
  add('resultAttention','results','结果需核对','筛选已完成但返回内容可能不完整的任务','file',
    '结果异常 核对结果 缺失 附件 空白 未传输 无效字符 截断');
  screen('progress','查看我的任务进度和等待原因','clock','排队 个人 结果');
  screen('connections','排查心跳、离线和 Worker 版本','server','升级 连不上 报到 故障');
  screen('queue','查看任务为什么没有开始','clock','等待 堵塞 积压 排队原因');
  screen('load','比较 Mac 和智能体的忙碌时长和并发峰值','usage','负载分析 利用率 闲置 资源 趋势 空闲 执行耗时');
  screen('executions','核对实际接单的设备和智能体','jobs','领取 历史 重试 补传');
  if(isAdmin()){
    if(!pool.demo){
      add('orgDepartments','users','部门管理','维护部门、用户与设备的对应关系','orgIcon','组织 部门 归档 调岗');
      add('orgPositions','users','岗位管理','按部门查看岗位授权和分配智能体','roleIcon','组织 职位 智能体 路由角色');
    }
    add('targetGuides','users','派单说明','按部门设置员工看到的业务名称和说明','people','智能体 岗位 别名 使用说明',()=>openTargetGuides());
    add('appExpiry','apps','到期巡检','查看即将到期和刚过期的应用令牌','clock','应用到期 过期 令牌 轮换');
    add('appPaused','apps','暂停新单的应用','核对暂停状态，在对应应用中恢复新单','plug','恢复接单 维护 暂停接入');
    add('appUnread','apps','未读绑定清单','核对签发或轮换后尚未读取清单的应用','plug','未联调 配置 接口 绑定');
    add('appLimited','apps','额度已满的应用','核对每日提交与未完成任务的上限','usage','配额 限额 超限');
    add('expiryNotices','apps','到期提醒','设置应用令牌的手机提醒','bell','应用到期通知 ntfy 推送',()=>expiryNotices.open());
    add('approvalNotices','apps','审批提醒','选择应用或运维待审请求的手机提醒','bell','审批通知 ntfy 待审 推送',()=>approvalNotices.open());
    screen('appOrders','查找各平台的原请求、审批决定和执行结果','jobs','审批历史 审批记录 审批编号 我的审批 原请求号 交付异常 工单追踪');
    add('approvals','apps','应用审批','核对外部平台提交的请求','check','待审批 审批中心 批准 拒绝',()=>openApprovals());
    add('guide','apps','应用接入指南','连接其他 Agent 平台','plug','接入方式 MCP OpenAPI HTTP Dify Coze n8n LangChain 外部',()=>apiGuide());
    if(!pool.demo)add('pendingEnrollments','nodes','接入待办','核对未报到设备和过期接入码','clock','待登记 首次心跳 即将过期 已过期 重新签发 批量清理',()=>openEnrollmentInbox());
    if(!pool.demo)add('batches','nodes','接入批次','检查批量接入进度和配置差异','jobs','登记 上线 Worker',()=>openEnrollmentHistory());
    add('pricing','usage','模型单价','查看计价规则与历史价格','usage','价格 模型 成本 token',()=>openPricing());
    add('audit','events','审计记录','按账号和时间核对操作','events','追溯 变更 日志',()=>openAudit());
  }
  if(staff){
    add('outages','connections','离线巡检','持续离线、恢复心跳和反复中断的设备','server','掉线 失联 故障 离线记录 中断记录 网络');
    add('outageNotices','connections','离线提醒','设置 Mac 持续离线的手机提醒','bell','心跳 设备离线通知 失联 ntfy 推送',()=>outageNotices.open());
    add('capacity','connections','接单诊断','按设备查看空闲并发和智能体上限','server','并发已满 无空位 暂停 维护 接单能力 成员上限',()=>$('#cnCapacity')?.click());
    add('readiness','nodes','投产检查','检查版本、回传和标准试单','check','验收 部署 试单',()=>openReadiness());
    add('trialCoverage','nodes','试单覆盖','按 Mac 核对智能体试单和未纳入原因','agentsIcon','补测 试单结果 未匹配 排除 联调',()=>openReadiness([],'',true));
    add('late','nodes','补传结果','核对超时后收到的执行结果','clock','逾期 租约 证据',()=>openLateList());
    add('blueprints','nodes','岗位方案','对照多台 Mac 的岗位配置','people','批量 智能体 偏差 角色',()=>openBlueprints());
    add('ledger','usage','用量月报','按部门、设备或模型核对用量','usage','账单 成本 费用 token 导出 应用月报 能力月报 执行明细',()=>openLedger());
    add('budgets','usage','部门预算','查看本月费用和预警','usage','成本 额度 用量',()=>openBudgets());
  }
  screen('marketplace','选择企业应用、填写表单与查看结果','plug','应用市场 合同审核 发布应用');
  screen('messages','未读、待办、稍后提醒与推送','bell','消息中心 审批 通知 个人提醒');
  screen('workbench','常用任务、草稿、会话与计划','home','员工工作台 我的工作');
  screen('overview','查看集群状态和待处理事项','home','首页 仪表盘');
  screen('nodes','查看 Mac、设备状态和智能体','server',staff?'设备列表 维护检查 接单 OpenClaw':'设备列表 OpenClaw');
  screen('agents','按岗位和技能查看接单能力','agentsIcon','agent skills 角色 成员');
  screen('commands','查看各台 Mac 的运维记录和操作回执','controls','升级 批量 运维记录 待审批');
  screen('operationBatches','按批次核对进度与各台 Mac 的处理结果','controls','运维进度 批量运维 同批次 升级进展 失败 异常');
  screen('jobs',employee?'查看自己的派单记录':'查看任务状态与详情','jobs','历史 结果');
  screen('remote','远程管理 Mac 与 OpenClaw','workerIcon','远程桌面 应用 系统更新 网络 登录项 插件 渠道 会话 工作区 定时任务 配置差异');
  screen('automation','定时、条件触发与流程联动','clock','自动化 条件 事件 消息 规则 计划');
  screen('studio','工作流画布与模板市场','flow','流程 分支 循环 变量 调试 版本 审批');
  screen('workflows','查看多步任务与执行轨迹','flow','流程 步骤');
  screen('apiCenter','配置各平台的应用接口与业务表单，导出绑定配置','controls','API 接入 表单 Dify n8n MCP HTTP OpenAPI 扣子 LangGraph');
  screen('apps','查看外部应用、能力与回执','plug','MCP API 第三方 Agent Dify n8n');
  screen('files','查看可用的文件与知识','file','知识库 文档');
  screen('analytics','任务、设备与效率趋势','usage','使用分析 重试 耗时 报表');
  screen('analytics/cost','按模型核对费用、用量和计价缺口','file','费用分析 计费 价格 成本');
  screen('analytics/staff','查看智能体交付、耗时和人工评价','people','员工表现 交付质量 绩效');
  screen('usage','按部门和设备查看统计','usage','成本 费用 Token');
  screen('events','查看控制端事件','events','日志 记录');
  screen('users','查看账号与员工派单范围','people','人员 部门 用户 管理员');
  return entries;
}

function closeQuickDetail(){
  if(selected?.fromQuick||selected?.fromResults||selected?.fromSent)clearScopedDetail();
}
document.addEventListener('visibilitychange',()=>{if(document.hidden)closeQuickDetail();});
window.addEventListener('pagehide',closeQuickDetail);

// Only match fields already visible to the current account. Keep the resource
// identity distinct from translated labels and from other Macs' agent IDs.
function quickItems(q=''){
  if(!pool)return [];
  const query=q.trim().toLowerCase(),words=query.split(/\s+/);
  const ranks=[[],[],[],[]];
  const matches=(keys)=>{
    if(!query)return 3;
    const fields=keys.filter(Boolean).map(k=>k.toLowerCase());
    if(fields.includes(query))return 0;
    if(fields.some(k=>k.startsWith(query)))return 1;
    if(fields.some(k=>k.includes(query)))return 2;
    return words.every(word=>fields.some(k=>k.includes(word)))?3:-1;
  };
  function include(item,keys){
    const rank=matches(keys);
    if(rank>=0)ranks[rank].push(item);
  }
  const firstMatch=ids=>ids.find(id=>id.toLowerCase()===query)||
    ids.find(id=>words.some(word=>id.toLowerCase().includes(word)))||ids[0];
  for(const {id,title,subtitle,icon,aliases} of quickFeatures()){
    include({kind:'feature',id,title,subtitle,icon},[title,aliases,subtitle]);
  }
  // Blank input offers destinations without displaying personal records.
  if(!query)return ranks[3];
  if(role()==='employee'){
    for(const {agent:id,byRole,status,name,description} of pool.employeeTargets||[]){
      if(!employeeAllowed(id,byRole))continue;
      const title=employeeLabel(byRole)+' · '+(name?name+' · ':'')+id;
      const subtitle=(employeeStatusNames[status]||'状态待更新')+' · 打开新建任务';
      include({kind:'target',id,byRole,title,subtitle,icon:byRole?'people':'agentsIcon'},[id,title,name,description]);
    }
  }
  if(canOpen('nodes'))for(const n of pool.nodes){
    const {id,name,department,group,tags}=n;
    const title=name||id,meta=[name&&name!==id&&id,department,group,nodeStates[nodeStatus(n)]];
    include({kind:'node',id,title,subtitle:meta.filter(Boolean).join(' · '),icon:'server'},
      [id,name,department,group,...(tags||[]),n.machine?.chip,nodeStates[nodeStatus(n)]]);
    for(const a of n.machine?.agents||[]){
      const roles=a.policy?.roles||[],role=firstMatch(roles);
      const skills=(a.skills||[]).filter(skillReady).map(s=>s.name);
      const skill=firstMatch(skills);
      const detail=[id,name!==id&&name,role&&'岗位 '+role];
      if(skill&&words.some(word=>skill.toLowerCase().includes(word)))detail.push('技能 '+skill);
      const label=agentWithId(a.name,a.id);
      include({kind:'agent',id:a.id,node:id,title:label,subtitle:detail.filter(Boolean).join(' · '),icon:'agentsIcon'},
        [a.id,a.name,label,...roles,...skills,id,name,department,group]);
    }
  }
  if(isAdmin())for(const app of pool.apps){
    const caps=app.capabilities.map(c=>c.id);
    const match=firstMatch(caps);
    const info=app.platform||app.environment||app.ownerLabel?appLabels(app):[];
    const subtitle=[app.id,appStatusNames[appStatus(app)],app.submissionsPaused&&app.revokedAt==null&&'已暂停新单',match&&'能力 '+match,...info].filter(Boolean).join(' · ');
    include({kind:'app',id:app.id,title:app.name||app.id,subtitle,icon:'plug'},[app.id,app.name,...info,...caps]);
  }
  return ranks.flat();
}

function quickVisit(item){
  if(!pool||document.hidden||!$('#warning').hidden||submitting||activeToken!==sessionStorage.getItem(tokenKey))return;
  function go(hash){
    // Dispatch the existing router synchronously, then open a dialog on its
    // destination. No pending action survives Back, sign-out or account change.
    if(location.hash!==hash)history.pushState(null,'',hash);
    route();
  }
  const {kind,id,node,byRole}=item;
  const missing=()=>toast('目标已变化，请刷新后重新查找。');
  if(kind==='feature'){
    const entry=quickFeatures().find(x=>x.id===id);
    if(!entry)return missing();
    const filters={orgDepartments:'/departments',orgPositions:'/positions',mgConfiguration:'/configuration',mgVerification:'/verification',mgHealing:'/healing',mgReliability:'/reliability',mgDispatch:'/dispatch',mgOncall:'/oncall',mgElastic:'/elastic',mgStorage:'/storage',mgServices:'/services',mgBackups:'/backups',mgVersions:'/versions',mgRollouts:'/rollouts',mgNotices:'/notifications',myArtifacts:'/files',resultAttention:'/?warning=any',appExpiry:'/?state=expiry',appPaused:'/?state=paused',appUnread:'/?state=unread',appLimited:'/?state=limited',outages:'/?state=outages'};
    go('#'+entry.destination+(filters[entry.id]||''));
    return entry.open?.();
  }
  if(!portalId.test(id))return missing();
  if(kind==='target'&&role()==='employee'&&typeof byRole==='boolean'&&employeeAllowed(id,byRole))
    return compose('','',{agent:id,byRole});
  if(kind==='job'&&(canOperate()||role()==='employee')){
    return openScopedDetail(id,{fromQuick:true});
  }
  if(kind==='node'&&canOpen('nodes')&&findNode(id))return go('#nodes/'+id);
  if(kind==='agent'&&canOpen('nodes')&&portalId.test(node)&&machineAgent(findNode(node),id))
    return go(agentRoute({id:node},id));
  if(kind==='app'&&isAdmin()&&appById(id))return go('#apps/'+id);
  return missing();
}
