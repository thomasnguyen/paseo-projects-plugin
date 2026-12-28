Projects turns one agent into a coordinator that hands work to threads. Each thread is its own agent in the same workspace. It works on one task and reports back to the coordinator when it finishes a turn. A Threads panel beside the chat groups the threads into Waiting on you, Working, Idle and Resolved.

## How it works

- For a new agent, turn on the "Project coordinator" control in its composer before you send the first message. The agent is created as a coordinator.
- For an agent that already exists, type `/project [name]` in its composer, or run "Make this agent a project coordinator" from the Command Center. Paseo only offers `/project` once the agent exists. Typed into a new agent's first message, it goes to the model as plain text.
- From the terminal, start an agent with the label `projects.role=coordinator`.
- The coordinator is the one agent you talk to. It is told to decide, brief and report, and to hand all longer work to threads, including merging, pushing and deploying.
- The coordinator gets five tools: `start_thread`, `list_threads`, `read_thread`, `message_thread` and `resolve_thread`.
- `start_thread` takes a brief in fixed fields: goal, background, done when, do not touch, and what to report. The thread receives them under those headings.
- Each thread uses the coordinator's provider, model and permission mode. The coordinator can pass `start_thread` another model as `provider/model`; the permission mode carries over only within the same provider.
- Threads are told to reply in one shape: the outcome in one line, then what changed, what was checked, what was not, and what is left.
- When a thread finishes a turn, the plugin saves the first line of its reply as the summary shown in the panel. It then queues the reply to the coordinator, so it never interrupts a running turn.
- The plugin decides how much of a reply wakes the coordinator. A reply that only repeats the question the thread already asked is not sent again. A turn you started by typing in the thread sends one line. A failure is always sent in full.
- The coordinator's own questions count too. When its reply ends with a `Question for you:` line, the panel lists it first under Waiting on you until you answer.
- The coordinator's composer shows a Threads pill that opens the panel.
- Selecting a thread opens its chat inside the panel, where you can reply, resolve it, or open it in a tab.
- A thread counts as resolved when you or the coordinator resolve it. It also counts as resolved after 7 days with no activity, unless it is waiting on a question. New activity reopens it.
- An agent made a coordinator in the middle of a turn gets its tools when that turn ends.

## Context tab

The Context tab holds the project name and instructions. The coordinator and every thread receive the instructions in their system prompt. The tab also lists the workspace's uncommitted files from `git status`.

## Limits

- Threads run on the Paseo host, not in the cloud. They stop when that machine sleeps.
- All threads share the workspace checkout, so two threads editing the same files can conflict.
- Tool calls follow the coordinator's permission mode. In Always Ask mode, each `start_thread` call needs approval.
