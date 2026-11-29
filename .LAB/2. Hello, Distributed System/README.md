# Hello, Distributed System

Source: [2. Hello, Distributed System.png](../src/2.%20Hello,%20Distributed%20System.png).

## The problem and the task

When two programs communicate, one can stop while the other is still working. Messages also take time. This lab makes those facts visible with a small walkie-talkie experiment: a client talks, a server answers, and then we stop the server during their conversation.

The image requires `server.js` and `client.js` communicating over Transmission Control Protocol (TCP), a round-trip time experiment, two independent processes, a chaos experiment, and a written record of the first observed failure. All are included here. The screenshot contains overlapping code fragments; this implementation follows its visible behavior rather than reproducing broken fragments.

Acceptance criteria:

- Three default messages receive acknowledgments (acks, meaning replies confirming receipt).
- Each ack produces a round-trip time (RTT) measurement.
- Adding 200 milliseconds of server delay increases RTT.
- Client and server have different process identifiers (PIDs).
- Killing the server after the first ack leaves the client running long enough to handle the lost connection.
- The server stays available after a normal client exits; an unavailable server produces a handled error.
- Real observations are saved in [verification.txt](verification.txt) and explained in [FAILURE_LOG.md](FAILURE_LOG.md).

## Starting from zero

A **process** is a running program. Each process has its own memory and timers. A PID is the operating system's number for that process. A **server** listens for connections; a **client** starts a connection. A **socket** is a program's endpoint for network communication. A **port** selects a listening service on a computer. `127.0.0.1`, called loopback or localhost, routes traffic back to this computer.

TCP transports an ordered stream of bytes. It does not preserve application message boundaries: a message can arrive in pieces, or several messages can arrive together. Here a newline ends each message. The client sends plain text lines, and the server sends JavaScript Object Notation (JSON) reply lines. Buffers collect chunks until a complete line exists.

The children with walkie-talkies in the source correspond to independent processes. They exchange information instead of sharing variables. The analogy stops at radio behavior: this TCP connection permits communication in both directions at the same time. Two processes on one computer model distributed communication, but they still share the computer's power and operating system. This is not a demonstration of separate-machine failure isolation.

### Separate memory and component responsibilities

A script file contains instructions; a process is a running instance of those instructions. The server's `let counter = 0` lives in server memory. Receiving its value gives the client a separate copy, not access to the server variable.

```mermaid
flowchart LR
    S["Server memory: counter = 1"] -->|"Message containing 1"| C["Client memory: receives its own copy"]
```

Changing the client's copy to `99` does not change the server counter. To request a server-side change, the client would need to send a supported command and the server would need code to handle it. This implementation has no set-counter command; the server increments its counter when sending greetings and acknowledgments.

Client and server names describe who initiates the connection, not who may send data. The server listens at a known address and port; the client initiates the connection. After connection, either side can send. Here the server sends the first application message, the greeting. Starting the client with no listener produces a handled connection error such as `ECONNREFUSED`, not a greeting.

### Framing: chunks are not messages

A byte is a small unit used to encode data. A **chunk** is a piece delivered to a data handler; a **buffer** is the temporary text accumulated by our code. Message framing means recognizing complete messages within that stream.

```mermaid
flowchart LR
    A["Incoming chunk: hel"] --> B["Buffer: hel; wait"]
    B -->|"Next chunk: lo-1 plus newline"| C["Complete line: hello-1"]
    C -->|"Process line"| D["Send acknowledgment"]
```

In `server.js`, `buffer += chunk` collects text and `buffer.indexOf('\n')` finds a line boundary. If one chunk contains `hello-1\nhello-`, the server processes exactly one complete message, `hello-1`, and retains `hello-` in its buffer. The loop also handles several complete lines arriving together.

## Architecture

This diagram shows the implemented components and their data ownership.

```mermaid
flowchart LR
    C["Kid A: client.js; own PID, memory and timers"] -->|"Text lines over TCP; localhost port 4000"| S["Kid B: server.js; own PID, memory and timers"]
    S -->|"JSON greeting and ack lines"| C
    V["verify.js: experiment controller"] -->|"Launch and observe owned child"| C
    V -->|"Launch; stop during chaos experiment"| S
```

`verify.js` supervises experiments; it is not part of the two-process conversation. No database, external service, dependency installation, or credentials are needed.

## Files

```text
2. Hello, Distributed System/
  README.md          Learning guide and commands
  server.js          TCP listener, framing, greeting and delayed acknowledgments
  client.js          Messages, framing, RTT measurement and bounded lifecycle
  verify.js          Automated baseline, delay, failure and refusal checks
  chaos.sh           Bash entry point for the portable chaos runner
  package.json       Node version requirement and convenient scripts
  verification.txt   Actual most recent execution evidence
  FAILURE_LOG.md     Interpretation of the first observed injected failure
  _inspection/       Local source-image crops; not a deliverable
```

## Run the conversation

Prerequisite: Node.js 18 or newer on your PATH. These commands use PowerShell. Start in the repository root, then change to the lab folder in each terminal:

```powershell
Set-Location -LiteralPath 'D:\.dev\.system_design_poridhi\.LAB\2. Hello, Distributed System'
node --version
```

In Terminal A:

```powershell
node server.js
```

Expect a server PID and `listening on 127.0.0.1:4000`. In Terminal B:

```powershell
node client.js
```

Expect a different PID, a greeting, `hello-1`, `hello-2`, `hello-3`, three acks with RTT values, and a closed connection after roughly five seconds of inactivity. Scheduling can affect timing. The server keeps listening. To send one custom message:

```powershell
node client.js 'hello from me'
```

While both are active, Terminal C can list their PIDs:

```powershell
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
  Where-Object { $_.CommandLine -match '(server|client)\.js' } |
  Select-Object ProcessId, CommandLine
```

Other labs can also match this filter; compare the displayed commands and PIDs with your terminals. After the client exits, only this lab's server should remain.

## Follow one message

The sequence below explains the path from connection to measurement.

```mermaid
sequenceDiagram
    participant C as client.js
    participant S as server.js
    C->>S: Open TCP connection
    S->>C: JSON greeting with server PID
    Note over C: Wait 250 ms; save monotonic send time
    C->>S: hello-1 plus newline
    Note over S: Buffer bytes; extract line; wait ACK_DELAY_MS
    S->>C: JSON ack with echo and counter
    Note over C: Match echo; measure RTT; remove awaiting-reply entry
    C->>S: Further messages at 1 second intervals
    Note over C,S: Inactivity ends the connection after about 5 seconds
```

`server.js` uses `net.createServer` and a counter stored only in the server. `client.js` uses `net.createConnection` and a map of local send times. `performance.now()` provides a monotonic clock: wall-clock adjustments do not change elapsed-time measurements. No clock synchronization between the processes is required, because both timestamps come from the client.

The buffers handle fragmented and combined TCP chunks. Error handlers are installed before normal communication. Socket close handlers clear timers, so dead connections cannot keep scheduled sends alive. The client has an eight-second hard deadline as a backup. The server accepts another client after one disconnects.

### What an acknowledgment confirms

The server's application acknowledgment confirms that its code extracted and handled the line. A simplified reply is `{"type":"ack","echo":"hello-1"}`; actual replies also contain the server PID and counter. This does not confirm durable storage: the lab has no storage operation.

The client's `sent` map holds send times for messages awaiting replies. A matching `echo` identifies the entry to measure and remove. Sending bytes and receiving an acknowledgment are different events. If `hello-2` was sent but its ack never arrived, the client cannot conclude that the server never processed it: the server might have processed it before the reply was lost. The result is uncertainty.

## Feel the latency

Stop Terminal A's server with Ctrl+C, then run:

```powershell
$env:ACK_DELAY_MS = '200'
node server.js
```

Run `node client.js` again in Terminal B. RTT should grow to approximately 200 ms or more. These are expected values, not promised measurements. RTT includes outbound transport, server processing and waiting, inbound transport, and event-loop scheduling. The inserted timer simulates **processing delay**, not an actual slower network. Loopback results do not predict internet performance.

For illustrative timestamps, sending at 1000 ms and receiving the ack at 1203 ms gives `RTT = 1203 - 1000 = 203 ms`. Both timestamps belong to the client; no server clock comparison is needed.

```mermaid
sequenceDiagram
    participant C as Client
    participant S as Server
    Note over C: Record send time: 1000 ms
    C->>S: hello-1
    Note over S: Process message and wait 200 ms
    S->>C: Acknowledgment
    Note over C: Receive time: 1203 ms; RTT: 203 ms
```

The RTT spans the entire journey, including the server's wait:

```mermaid
flowchart LR
    A["Message travels to server"] --> B["Server waits 200 ms"]
    B --> C["Reply travels to client"]
```

It would be inaccurate to call the full 203 ms network time. About 200 ms comes from the deliberate server wait; the remaining time includes transport and other processing or scheduling overhead. Like a letter's round trip, elapsed time includes how long the recipient waits before replying. Changing only that wait from 200 ms to 500 ms would yield about 503 ms if the other overhead stayed roughly the same. These numbers explain the calculation; they are not new measurements.

Stop the server before restoring the baseline:

```powershell
Remove-Item Env:ACK_DELAY_MS -ErrorAction SilentlyContinue
```

`PORT` optionally changes the port on both sides. Defaults are 4000 and zero ack delay. Use valid numeric settings; this teaching program is not a general configuration validator. The automated runner selects an operating-system-assigned port with `PORT=0` and passes that actual port to its client, avoiding an existing manual server.

## Partial failure and automated verification

A partial failure means one component fails while another still runs. This diagram shows the injected event and the client's possible responses.

```mermaid
flowchart TD
    A["First ack received"] -->|"Runner confirms different live PIDs"| B["Runner kills its server child"]
    B -->|"Operating system reports stream end"| C["Client logs closure; clears timers"]
    B -->|"Socket error such as reset"| D["Client logs error; exits with code 1"]
    B -->|"No timely transport notification"| E["Client inactivity or hard deadline"]
```

The precise TCP notification depends on the operating system and timing. A FIN (TCP's end-of-stream indication) can be observed after a killed process; a reset is also possible. Neither alone proves why the peer disappeared. An exit code of zero means this client handled closure normally; it does not mean the server completed the conversation. Missing acks are shown separately.

The controller and client have distinct responsibilities during the failure:

```mermaid
sequenceDiagram
    participant V as verify.js
    participant S as Server
    participant C as Client
    S->>C: First acknowledgment
    V->>S: Forcefully stop owned server process
    Note over S: Server stopped
    Note over C: Client remains alive to handle failure
    C->>C: Handle socket notification and clear timers
```

Independence does not mean one component's failure cannot affect another's work. Losing the server prevents further replies. It means the server's death does not directly terminate the client process. The client may deliberately exit after handling the problem; it need not run forever to demonstrate independence.

### Timeouts bound waiting, not uncertainty

A timeout is a waiting limit. The client's socket inactivity timeout calls `socket.end()` after about five seconds without activity. Its eight-second overall deadline calls `socket.destroy()` and sets exit code `1`, even if activity has continued. These timers follow separate conditions.

```mermaid
flowchart LR
    W["Client waiting"] -->|"About 5 seconds without activity"| I["End connection"]
    W -->|"8-second overall deadline"| H["Destroy connection; report failure"]
```

No timely acknowledgment means "I did not get a reply in time," not "the server crashed." The server could be slow or communication could have stalled. Timer callbacks can also run later than their nominal deadlines because of scheduling. Closing the socket clears the timers and prevents later scheduled messages from being sent.

Run the complete verification in either PowerShell or Bash:

```powershell
node verify.js
```

Run only the chaos experiment:

```powershell
node verify.js --chaos
```

The source's Bash workflow is also available:

```bash
bash chaos.sh
```

The controller waits for actual log events, kills only its own server child, verifies the first ack and distinct PIDs, observes the client response, and cleans up its children. Windows forcefully terminates the child when requested through Node's `SIGKILL` interface; this is not Unix signal delivery. `chaos.sh` delegates to the same runner, avoiding platform-specific `nc`, `grep`, and broad process-killing commands. No custom-message argument is supported by the chaos wrapper; custom input is available through `client.js`.

The full run checks baseline exchange, 200 ms delayed replies, server loss after the first ack, server survival after normal client exit, and connection refusal after a listener stops. Every run replaces `verification.txt`; preserve a copy if comparing runs. `FAILURE_LOG.md` records the first completed injected failure, not every later run.

### Interpret the checks and historical evidence

A successful failure check is different from a successful conversation. The chaos scenario intentionally interrupts the exchange:

```mermaid
flowchart LR
    A["Chaos check: stop server after first ack"] --> B["Client handles lost connection"]
    B --> C["Failure check passes"]
    B --> D["Conversation remains incomplete"]
```

The recorded Windows run in `verification.txt` completed at `2026-10-08T19:08:19.603Z` (9 October 2026 in Asia/Dhaka). Its baseline RTTs were 1.07, 0.8 and 1 ms; delayed RTTs were 202.71, 202.5 and 202.28 ms. During chaos it recorded one ack at 205.26 ms, then `ECONNRESET` and client exit code `1`. These are historical observations, not experiments rerun during teaching or consolidation.

The chaos log reports `unacknowledged=0` because the only sent message received its reply. The remaining two planned messages were never sent: the connection closed and their timers were cleared first. Zero outstanding replies therefore does not prove all planned messages succeeded.

| Requirement | Responsible artifact and state | Observable check |
| --- | --- | --- |
| Establish a conversation | `server.js` listener; `client.js` connection | Connected log followed by greeting |
| Recognize complete messages | Newline framing and buffers in both scripts | Complete lines handled; incomplete remainder retained, as illustrated above |
| Confirm three default messages | Server ack `echo`; client `sent` map and `rtts` array | Inspect matching acks for all three messages; runner asserts three RTT samples and exit code 0 |
| Show latency contribution | Server `ACK_DELAY_MS`; client `performance.now()` | Runner asserts delayed samples are at least delay minus a 10 ms tolerance |
| Show separate processes | Runner's child PIDs | Runner asserts distinct PIDs and client still running before kill |
| Observe partial failure | Runner terminates owned server; client socket handlers | Runner asserts one RTT sample and a closure log; historical log additionally shows ECONNRESET and exit code 1 |
| Handle unavailable listener | Client error handler | Runner asserts ECONNREFUSED and exit code 1 |

The framing examples explain the code but are not dedicated automated fragmentation tests. The chaos runner does not require ECONNRESET or a particular client exit code; the reported result describes what occurred on this host. Passing these checks establishes the tested scenarios, not every possible failure mode.

## Transfer example: a temperature-reporting system

This design exercise applies the lab's ideas to a different system. It is a proposal, not implemented behavior in these scripts. Assume a sensor sends a temperature reading to a collector, and "stored" means committed to durable storage that survives a collector restart.

```mermaid
flowchart LR
    S["Sensor process"] -->|"Reading: 24 degrees Celsius"| C["Collector process"]
    C -->|"Acknowledgment after durable storage"| S
```

The sensor initiates the connection to the collector's known address and port. Each JSON message ends with a newline. For example, it sends `{"readingId":"sensor-7-42","temperatureC":24}`. After committing the reading, the collector replies with `{"type":"ack","readingId":"sensor-7-42","status":"stored"}`. The identifier connects the reply to the exact reading; the acknowledgment's contract now includes durable storage, which the lab's ack does not.

After a timeout, the sensor concludes "Storage is unconfirmed." The collector may already have committed the reading before losing the reply. A retry reuses the same `readingId`:

```mermaid
sequenceDiagram
    participant S as Sensor
    participant C as Collector
    participant D as Durable storage
    S->>C: Reading with readingId
    C->>D: Commit reading with unique readingId
    C--xS: Acknowledgment lost
    S->>C: Retry with the same readingId
    C->>D: Check existing reading
    C->>S: Acknowledge already-stored reading
```

The retry must not create a duplicate record. This property is called **idempotency**: repeating the same logical operation does not repeat its effect. Storage must enforce uniqueness atomically, so concurrent retries cannot both insert the same identifier. A separate unchecked "look up, then insert" sequence is insufficient. An existing record with the same identifier and temperature can be acknowledged again; the same identifier with a different temperature should be rejected as a conflict.

Successful exchange checks both sides: the sensor received a matching stored acknowledgment, and storage contains the correct identifier and temperature. Retry checks should additionally confirm one stored record after repeated submissions and rejection of conflicting payloads. These proposed checks were not run, and this lab has no collector database or retry implementation.

## Troubleshooting, limits and cleanup

| Observation | Meaning and action |
| --- | --- |
| `EADDRINUSE` | Another process owns the port. Stop your known server with Ctrl+C or choose another PORT. |
| `ECONNREFUSED` | No listener accepted the connection. Start the server and check the port. |
| Few or no RTT samples | Messages were not acknowledged before closure. Inspect both logs. |
| Hard timeout | Conversation exceeded eight seconds. Large delays can intentionally cause this. |
| Child process permission error | The execution environment blocked starting processes; actual experiments need permission to launch local children. |

The server binds to loopback to keep the experiment local. Input has size limits, but this is a trusted teaching protocol with no encryption, authentication, retries, heartbeat, persistence, or production backpressure strategy. TCP delivery is not proof that an application processed a message; an application ack supplies that extra evidence. A timeout indicates uncertainty, not proof of a crash. Killing this server is a process failure, not a simulated silent network partition.

Stop manually started servers with Ctrl+C in their own terminals. The runner cleans up only the children it created. No paid resources or external infrastructure exist to remove.

Mermaid blocks were checked for consistency with the code; rendering verification is recorded separately if performed. The screenshot's example PIDs and RTTs are illustrative; consult the included execution evidence for this machine's actual values.

## What you learned

- Latency is elapsed time; RTT measures the whole request/reply path.
- Separate processes communicate through messages and have separate ordinary JavaScript memory.
- One process can disappear without crashing the other, but both still share machine-level risks here.
- Framing, error handling and timer cleanup turn a byte stream into a bounded conversation.

Why use newlines? TCP has no message boundaries. Why measure on one clock? It avoids comparing unrelated clocks. Does a clean client exit prove a successful conversation? No: check which messages received acks.
