# Soul Stack v0.1 待办调研与优先级建议

2026 年 12 月 17 日查阅三款产品的公开帮助文档。下表记录交互做法与取舍，未对竞品做通知送达率测试。

| 能力 | 公开资料中的做法 | Soul Stack 建议 |
| --- | --- | --- |
| 清单 | [TickTick](https://help.ticktick.com/articles/7055782422935240704) 将自建清单和按日期聚合的智能清单分开。[Microsoft To Do](https://support.microsoft.com/en-gb/todo/my-day-and-suggestions) 让用户从不同清单挑选当天要做的事。 | 首版提供今天、即将到来、无计划、已完成。项目与清单引用同一条待办，跨天保留原计划日期。 |
| 筛选 | [Todoist](https://www.todoist.com/help/todoist/features/introduction-to-filters-V98wIH) 区分固定视图和可保存的查询，可组合项目、优先级、日期等条件。 | 首版支持按状态和项目筛选，包括未关联项目的任务。先观察高频组合，再做筛选收藏。 |
| 快捷录入 | [TickTick 桌面端](https://help.ticktick.com/articles/7055782422935240704) 可直接输入标题、回车创建，也可以撤销时间识别。 | 手动输入标题即可保存。对话中将识别出的字段列在审批卡上，时间不确定时先问。 |
| 搜索 | [Microsoft To Do](https://support.microsoft.com/en-us/todo/sort-and-search-in-lists) 可在任务、步骤、标签和备注里找关键词，点结果打开原记录。 | 优先支持标题和说明检索，结果可打开详情，保留项目和状态便于辨认同名项。 |
| 提醒 | Todoist 区分[计划日期](https://www.todoist.com/help/todoist/features/schedule-a-date-and-time-for-your-todoist-tasks-q7VobO)与[截止日](https://www.todoist.com/help/todoist/features/introduction-to-deadlines-in-todoist-uMqbSLM6U)。[Microsoft To Do](https://support.microsoft.com/en-us/todo/add-due-dates-and-reminders-in-microsoft-to-do) 可以单独设置提醒时刻。 | 三个字段独立可空。先验证关闭网页后系统能通知、改期后旧提醒失效、停机恢复后只补发一次。通知未获授权时明确显示失败原因。 |
| 重复任务 | [Todoist](https://www.todoist.com/help/todoist/features/introduction-to-recurring-dates-YUYVJJAV) 和 [TickTick](https://help.ticktick.com/articles/7055782206349770752) 都区分按原计划或实际完成日推算下次日期，也支持修改单次安排。 | 后续单独设计系列规则和每次执行记录。改期、取消时明确选择「仅这次」或「整个系列」，保留过去每次的实际完成时间。 |

## 建议的验收顺序

1. **先验证手动操作。** 只写标题即可录入。随后补充项目、计划日和提醒，从今天与项目详情打开同一条待办。修改、取消、删除、恢复后，检查清单、操作记录和提醒状态。
2. **再验证对话和检索。** 用自然语言创建或修改，逐项审批后回读，重试不重复写入。同名记录先列候选，用户能按关键词和项目找到原条目。
3. **最后再扩展筛选和重复规则。** 例如每周一交表与每次完成三天后浇花，若都推迟到周二才完成，前者下次仍应落在周一，后者应落在周五。需要同时验证单次改期、系列修改、历史回读与提醒去重，再开放重复设置。
