# First observed partial failure

Evidence: [verification.txt](verification.txt). The first completed injected failure ran on Windows with Node.js v24.19.0 on 9 October 2026, Asia/Dhaka. The report records its completion as `2026-10-08T19:08:19.603Z` in UTC.

## What we did

1. Started the server as PID 8624, listening on loopback port 56265 with a 200 ms acknowledgment delay.
2. Started the independent client as PID 9840.
3. Waited for the client to acknowledge receipt of the reply to `hello-1`. Its measured RTT was 205.26 ms.
4. Confirmed the client was still running, then forcefully terminated only the server child created by the runner.
5. Observed the client handle the failed connection and finish.

## What actually happened

The client reported:

```text
[client pid=9840] heard ack for "hello-1", RTT=205.26ms
[client pid=9840] socket error: ECONNRESET
[client pid=9840] line closed. RTT samples: [205.26] ms; unacknowledged=0
```

Client exit code: **1**. The client did not crash because an error event lacked a handler; its handler deliberately marked the connection failure and its close handler cleared timers. The second and third scheduled messages were never sent. `unacknowledged=0` counts sent messages awaiting replies, so it does not claim all three planned messages completed.

This is a partial failure: the server stopped first while the independent client was alive to observe and handle the socket reset. The client then ended by its own lifecycle policy. Independence does not require it to run forever after losing its only useful connection.

The source's example shows an end-of-stream notification and exit code zero. That is a possible result, not a required result on every operating system. This run produced a reset instead. A transport notification alone cannot distinguish a process kill from every other cause of connection loss; here the controller's recorded action establishes the cause.

## Related observations

| Experiment | Actual result |
| --- | --- |
| Baseline RTT | 1.07, 0.8, 1 ms |
| 200 ms added server delay | 202.71, 202.5, 202.28 ms |
| Normal client exit | Code 0; server still running |
| Server terminated after first ack | Client handled ECONNRESET, code 1 |
| Connect with no listener | Client handled ECONNREFUSED, code 1 |

All four scenarios passed the runner's checks. Each child server was cleaned up by the controller. These are local measurements, not predictions for another machine or the internet.

## Verification limits

The initial sandboxed attempt could not spawn child processes (`EPERM`). After permission was granted, the complete experiment ran successfully. This permission failure concerns the execution environment, not the TCP conversation.

The Bash wrapper was inspected but not executed on this Windows host. Mermaid syntax and diagram/code consistency were reviewed without a renderer. Silent network partitions, separate-machine failures, production traffic, and long-running operation were not tested.
