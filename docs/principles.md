# Tree Sidebar design principles

浏览只改变焦点与高亮，折叠只改变可见性。分组、排序和任务计数依据真实活动与用户明确的整理操作，归档保护独立判断。

## What should stay put

- **Reading history.** Opening a quiet conversation highlights it in **Inactive** or **Closed**. A provider may initialize just to load history. Only a new turn, a change in work or attention, or an explicit change such as pinning should affect its placement. Navigation can reveal a row within its group.
- **Folding a workspace.** The title still represents the same main chat. Count its tasks before hiding or paging child rows. A running task can fail or finish while folded. Opening a file highlights it inside **Open panels** and keeps the group open.
- **Archiving a group.** Derive candidates from the same groups the reader sees. Protect the workspace being viewed and the branch containing a viewed conversation. Check eligibility again before execution, since work can start while the confirmation dialog is open.

## How to verify a change

1. Open a quiet conversation, switch away and return. Check the group, row order and page. Preview a group archive while reading it and verify the skip. Start a new turn and verify the row can leave the group.
2. Give the main chat a running worker and open a panel. Fold, unfold and fold again. The count must stay steady. Change the worker state while folded and check the title before reopening.

Keep these transitions covered in [sidebar tests](../tests/sidebar-transitions.test.ts) and [closed history tests](../tests/closed-sessions.test.ts). See [rendering and performance](architecture-performance.md) for the host data available at startup.
