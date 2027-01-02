---
name: handoff
description: Hand work over to another agent session, in this project or a different one, by giving it a message with the background, the decisions, the current state and what to do first. For when part of a conversation should continue in a session of its own, or turns into work on another project.
disable-model-invocation: true
argument-hint: "optionally the project to hand off to, and what to hand off, for example: `country-coder`, `rapid only the build changes`, `the design doc`"
---

Hand work in this conversation over to another session. That session hasn't seen this conversation, so the message has to stand on its own.

If the argument starts with the name of another project, that's the target, and anything after it says what to hand off. Otherwise the target is this project, and the whole argument says what to hand off. If there's no argument, or it's unclear, work out the project and the work from the conversation, and confirm them with the user.

Only do this when the user asks for a handoff. Otherwise, suggest it and wait.

## 1. Choose how to deliver it

First, which session:
- **In this project:** a new one, unless the user names one that's already open. Don't pick the session you're in, which can be in the list too.
- **In another project:** one that's already open there, or else a new one.

Then, how. What's possible depends on your harness, so check which tools you have:

- **Message an open session**, if you can list sessions and send them messages (e.g. `ListAgents` and `SendMessage` in Claude Code).
  - Match on the project's folder. Some sessions show only a title, and a title that sounds right is only a guess: ask before using it.
  - If more than one matches, ask which to use. Prefer one on this machine, because a session running elsewhere can't open local file paths.
- **Start a new session**, if your harness can start one in the target project's folder.
  - Ask first, unless the user already asked for a new session, or your harness only suggests one and the user starts it (e.g. with a button).
  - If it limits the length of the message, save the full message to a file outside the repo, and send a short one that says what the work is and gives the file's full path.
  - If it can't start one there, but it can send messages, ask the user to open one and tell you when it's ready.
- **Give the user the message to paste**, if neither of those works. This works everywhere, including when the other project uses a different harness. Print it in a code block.

A list of sessions can include personal ones. Don't copy their names into files or messages.

## 2. Check the current state

- Look at the target repo as it is now: branch, uncommitted changes, and any open PRs or issues that matter to this work. Read only; the other session makes the changes.
- In the same project, both sessions may share one checkout. Note any uncommitted changes, and which of them belong to the work you're handing off. If both sessions will edit files, suggest a branch and worktree for the new one.
- If scripts or data files need to go along, gather them, check that they still work, and note their full paths. Temp folders can be cleared by a reboot, so save anything that has to last somewhere durable, outside both repos unless the user says otherwise.

## 3. Write the message

Start with one line that makes sense alone, naming the work, and the project it came from if that's a different one. It may be all the user sees until they expand the message. Then cover these, leaving out any that are empty:

- **Background:** what this is about and why it came up, with links to the issues, PRs and docs.
- **Decided:** only what the user actually said or agreed to.
- **Proposed:** what you suggested and the user hasn't agreed to. Keep it apart from "Decided", because the new session can't tell the two apart on its own.
- **Open questions:** what to settle with the user before starting.
- **Current state:** what's done, what isn't, and full paths to any files.
- **Lessons:** what didn't work, and anything surprising.
- **First step, and where to stop:** for example a draft to review, a commit, or a PR. If the user didn't say where to stop, say that.

Mark anything private, so it doesn't end up in a public repo. Leave out tokens, keys and passwords.

A handoff passes on context, not permission. Don't write that the user has approved a push, a publish or anything else the new session would normally ask about. If something was denied in this session, don't ask the other one to do it; tell the user instead.

## 4. Deliver it, and report

Deliver the message the way you chose in step 1. If you sent it to an open session, success means it arrived, not that it was read: the other session may hold it until the user approves it.

Then tell the user, in a few lines:
- which session it went to, and that they may need to approve it there (or start it, or that it's ready to paste)
- what was handed off, and the paths of any files
- what's left to do in this session, if anything

Don't add a note about the handoff to this project's files, and don't carry on with the work you handed off.
