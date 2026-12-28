// Item ids and wording are stable. Introduce a new id if a question changes.
export const scales = ['不便回答', '非常不同意', '不同意', '一般', '同意', '非常同意']
export const thresholds = [5, 10, 15]
export const prompts = {
  priorities: ['工作重点', '我清楚这段时间最重要的工作目标。'],
  tools: ['工作资源', '我有完成工作所需的工具和信息。'],
  workload: ['工作节奏', '我能在合理的时间内完成分配的工作。'],
  rest: ['休息安排', '现有工作安排让我有足够的休息时间。'],
  support: ['团队支持', '遇到困难时，我能及时获得同事的支持。'],
  voice: ['意见表达', '我可以放心地提出与团队不同的意见。'],
  handoff: ['工作交接', '交接时，我能获得继续工作所需的信息。'],
  roles: ['职责分工', '跨团队协作时，我知道应当联系谁。'],
  feedback: ['工作反馈', '我能获得对改进工作有帮助的具体反馈。'],
  learning: ['学习机会', '我有机会学习工作所需的新技能。'],
  recognition: ['贡献认可', '我的工作贡献能够得到认可。'],
  safety: ['安全保障', '我知道如何报告工作中的安全隐患。'],
  onboarding: ['入职支持', '我能找到适用于本岗位的工作指引。'],
  changes: ['变更沟通', '涉及我工作的变化会提前告知我。'],
  followup: ['意见跟进', '团队会说明员工意见的后续处理情况。'],
}
export const templates = [
  ['工作体验', ['priorities', 'tools', 'workload', 'support', 'voice']],
  ['排班与交接', ['workload', 'rest', 'handoff', 'changes', 'safety']],
  ['协作与沟通', ['roles', 'handoff', 'voice', 'changes', 'followup']],
  ['成长与支持', ['onboarding', 'feedback', 'learning', 'recognition']],
]
export const privacy =
  '每人限交一次，可对任何题选择不便回答。系统保留参与标记和各题累计值，不提供个人答案。数据库运维记录、备份差异或熟人推断仍可能关联个人，无法保证绝对匿名。'
