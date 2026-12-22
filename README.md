# OnlyErrors

A small, read-only desktop app for finding and reading errors in AWS CloudWatch Logs. Errors only. No noise.

## Install

1. Download the `.dmg` from the [latest release](https://github.com/mcmantai/OnlyErrors/releases/latest), open it, and drag OnlyErrors into Applications.
2. Open OnlyErrors. macOS will block it the first time, because the app is not registered with Apple.
3. Go to **System Settings > Privacy & Security** and choose **Open Anyway**.

It runs on Apple silicon and Intel Macs. It should build on Windows and Linux too, but that is untested.

**Updating:** when a new version is out, **Update and restart** appears at the top of the window. Nothing is installed until you click it. OnlyErrors looks for a new version when it opens, and when you choose **Check for updates** in the command palette. Your settings and saved queries are kept. Version 0.3.0 can only open the download page, so replace that one by hand.

## Build it yourself

Needs Node 20+, Rust, and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your system.

```bash
git clone https://github.com/mcmantai/OnlyErrors.git
cd OnlyErrors
npm install
npm run tauri build
```

The app is created in `src-tauri/target/release/bundle`. To update, run `git pull` and build again.

## Keyboard

Press ⌘K (Ctrl+K elsewhere) for the command palette. It runs any action or saved query, changes the time range, profile or region, and shows the errors in a log group when you type part of its name. To search several log groups at once, press Tab on each one, then Return.

To keep one search while you run another, press ⌘T or the plus button for a new tab. Tabs sit along the bottom of the window, and each has its own results, filters, profile and region. Double-click a tab to rename it. Tabs close when you quit.

To change a saved query, choose **Manage saved queries** from the bookmark menu, pick it on the left, then choose **Edit**. If you run one and then change the search, the same menu offers to update it.

Typing in the search box filters the errors already on screen. Press Return to search AWS for the text. Click a column heading to sort by it, and again to reverse the order.

| Shortcut | Action |
|---|---|
| ⌘↩ | Run the query, or stop it |
| ⌘L | Choose log groups |
| ⌘F | Search error text |
| ⌘S | Save this query |
| ⌘E | Export as CSV |
| ⌘1, ⌘2, ⌘, | Errors, saved queries, settings |
| ⌘T, ⌘W | Open or close a tab |
| ⌃Tab, ⌃⇧Tab | Next or previous tab |
| ⌘G | Switch between grouped errors and every event |
| ↑ ↓ Esc | Move through the errors, close the details |
| ← → | Newer or older occurrence of the selected error |

## AWS access

OnlyErrors reads profile names from `~/.aws/config` and `~/.aws/credentials`, and the AWS SDK resolves credentials, including SSO. For an SSO profile, sign in first with `aws sso login --profile NAME`. Profiles that prompt for an MFA code are not supported.

The app can call four operations, all of them read-only. A guard on the AWS client blocks everything else before a request is built (`src-tauri/src/aws.rs`). This is the IAM policy it needs:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": [
      "logs:DescribeLogGroups",
      "logs:FilterLogEvents",
      "states:ListStateMachines",
      "states:DescribeStateMachine"
    ],
    "Resource": "*"
  }]
}
```

The two `states` permissions are optional. They let the app show which Step Functions state machines use a Lambda function. Without them, everything else still works.

## Error details

Click an error to see what it means, when it's a common AWS or Lambda error, and its stack trace. For Lambda functions you also get:

- **State machine:** the state machines in the region that run the function, and the steps before and after it. This comes from their definitions, so it doesn't prove that a state machine started this particular request.
- **This request:** every log line from the same request, with its errors marked, how long it ran and the memory it used. It starts collapsed. JSON lines show only their message until you choose Show all.

These load when you open an error and are kept in memory only.

Drag the panel's left edge to change its width, or double-click the edge to reset it.

## Cost

Searches use `FilterLogEvents`, which has no per-GB scan charge. CloudWatch Logs Insights does charge per GB scanned, so the app doesn't use it and the guard blocks it. AWS's normal data transfer rates apply to what is downloaded, which is the lines that match your rules and the lines of each request you open. Looking up state machines only reads their definitions; AWS charges for running them, which the app can't do. Searches are split into pieces of time that are read side by side, newest first, and the app stays under the number of calls AWS allows each second. Very large log groups can still be slow; you can stop at any time and continue later.

## How errors are found

1. CloudWatch filters events with a pattern built from your detection rules. AWS supports only simple regular expressions. If a rule uses groups, character sets or anchors, the app asks before downloading every log line in the range and checking them itself.
2. The app checks each match again. It drops events logged as info, debug or warning, and phrases like "0 errors", unless there is a traceback or a Lambda timeout. It also drops CloudWatch metrics written as log lines (the embedded metric format), unless the line reports an error itself.

The ERROR and FATAL rules also cover lines logged at that level in another way: numbered levels (50 and 60), `CRITICAL`, and Go's `panic:`. When Lambda's end-of-request summary repeats a failure that is already listed, only the failure is shown. Log groups that no longer exist are skipped, and the app says which.

Rules can be edited in Settings, where you can also paste a log line to see whether it counts as an error, and why. The line is checked on your computer and isn't saved. Changes to settings are saved as you make them. Saved queries keep their own copy of the rules.

Settings also has a leave-out list for errors you already know about. Any error containing that text is hidden from the results, with a count and a way to show it. The kinds of noise in step 2 (info, debug and warning lines, "0 errors" and metrics) are on the same list, and each can be switched off or removed.

Repeats of one error are shown as a single row with a count. Two errors are the same when their log group, severity, type, message and failing code line match, ignoring IDs, numbers and times. Counts cover what has been searched so far; a "+" means there is more of the time range left to search.

## What is stored

Settings and saved queries, in a local SQLite file. The names of the log groups you searched last are kept too, so the app can start with them; you can turn that off in Settings. Credentials and log contents are never written, except when you export results to a file you choose.

## Network use

OnlyErrors talks to AWS, and to GitHub once each time it opens and whenever you choose **Check for updates**, to ask for the latest version number. If you choose to update, it downloads the new version from GitHub and refuses it unless it was signed with the project's key. These requests contain no logs, AWS details or personal information. You can turn the automatic check off in Settings.

## Development

```bash
npm run tauri dev      # the app
npm run dev            # the interface in a browser, with demo data
npm test               # frontend tests
npm run build && cargo test --manifest-path src-tauri/Cargo.toml
```

To release a version:

1. Change `version` in `package.json` and `src-tauri/Cargo.toml`, run `npm install` and the tests, and commit.
2. Tag the commit and push the tag: `git tag v0.4.0 && git push origin v0.4.0`.
3. GitHub builds and signs the app, and creates a draft release. Try the download, then publish the draft. OnlyErrors offers the new version the next time it is opened.

Updates are signed with the `TAURI_SIGNING_PRIVATE_KEY` repository secret. In a fork, create your own key with `npm run tauri signer generate`, and change `pubkey` and the GitHub addresses.

## License

[MIT](LICENSE)
