# gRPC vs. REST in Practice

[Lab source image](../src/5.%20gRPC%20vs.%20REST%20in%20Practice.png) (local to the course workspace)

An application asks for the user with ID `u-42`. It can request the resource `/users/u-42` over HTTP or call a remote method named `GetUser`. This lab builds both application programming interfaces (APIs), checks that they return the same data, and measures message size, response time, and throughput.

## How a lookup works

A **client** is a program that asks for data. A **server** receives that request and sends a response. Here, the client supplies a user ID and expects the corresponding stored record. The request identifies the user to look up, and the response reports the outcome and carries the user's details when found.

**REST** stands for Representational State Transfer. This REST API uses Hypertext Transfer Protocol (HTTP) methods and resource URLs. `GET` reads a resource. The server returns JavaScript Object Notation (JSON), a text format with familiar field names such as `user_id` and `name`.

**gRPC** implements remote procedure calls (RPCs), where a client calls a named method on another process. The `.proto` file defines the method, its input, and its output. Protocol Buffers (Protobuf) encodes fields using numbers from that file and carries the binary messages over HTTP/2. HTTP/2 lets several calls share one connection at the same time.

```mermaid
flowchart LR
    Client[Client or load tool]
    Rest["Express REST on port 3000"]
    Rpc["gRPC UserService on port 50051"]
    Fixture["Same sample record from users.js"]
    Client -->|HTTP/1.1 GET with ID in URL| Rest
    Client -->|HTTP/2 GetUser with Protobuf ID| Rpc
    Rest -->|Look up ID| Fixture
    Rpc -->|Look up ID| Fixture
```

Both server processes load the fixture from `users.js`. Each has its own in-memory copy. The lab needs no database or network service beyond the two loopback listeners on `127.0.0.1`.

```mermaid
sequenceDiagram
    participant C as Client
    participant R as REST server
    participant G as gRPC server
    C->>R: GET /users/u-42
    R-->>C: HTTP 200 and JSON user
    C->>G: GetUser with user_id u-42
    G-->>C: Protobuf user and gRPC OK
    C->>R: GET /users/missing
    R-->>C: HTTP 404 and JSON error
    C->>G: GetUser with user_id missing
    G-->>C: gRPC NOT_FOUND
```

`rest-server.js` reads `req.params.id` from the URL. `grpc-server.js` gets the same ID from `call.request.user_id` after decoding. The `keepCase` loader option preserves names such as `user_id` and `created_at`. The response contains a nested `preferences` object and a `tags` array, represented in Protobuf as a nested message and a `repeated string`. `Map.get()` returns no record for an unknown ID, including strings such as `constructor` that have special meanings on plain JavaScript objects.

### Trace an ID through the lookup

For REST, `GET /users/u-99` puts the ID `u-99` in the URL. For gRPC, calling `GetUser` with `{ user_id: "u-99" }` puts the same ID in a message field.

```mermaid
flowchart LR
    R["REST URL /users/u-99"] -->|Extract req.params.id| ID["u-99"]
    G["gRPC field user_id = u-99"] -->|Read call.request.user_id| ID
    ID -->|Look up key| S["Stored records"]
```

Both handlers pass the extracted ID to `users.get(...)`. The fixture contains `u-42`, so that lookup succeeds. It contains no `u-99`, so that lookup produces a missing-record response.

```mermaid
flowchart TD
    A["Handler receives user ID"] -->|Look up ID| B{"Does the record exist?"}
    B -->|Yes| C["Return user details with HTTP 200 or gRPC OK"]
    B -->|No| D["Return HTTP 404 or gRPC NOT_FOUND"]
```

HTTP `200` indicates success for this REST lookup. `res.json(user)` sends the record as JSON. A shortened view of the successful response is below. A client displaying the user's name reads the `name` field and gets `"Anika Rahman"`.

```json
{
  "user_id": "u-42",
  "name": "Anika Rahman",
  "email": "anika@example.com"
}
```

For an absent user, the REST handler sends HTTP `404` with `{"error":"not_found"}`. The gRPC handler sends `grpc.status.NOT_FOUND`. Both describe a missing user through their respective status systems.

### Understand the gRPC contract and bytes

A **schema** defines the message fields and their types. This excerpt from [user.proto](proto/user.proto) defines the lookup operation and its input.

```protobuf
service UserService {
  rpc GetUser (UserRequest) returns (UserResponse);
}

message UserRequest {
  string user_id = 1;
}
```

`UserService` groups operations, and `rpc` declares an operation a client can call remotely. `GetUser` accepts a `UserRequest` containing the ID and returns a `UserResponse` containing the user's details. In `string user_id = 1`, `string` means text, `user_id` names the field, and `1` identifies that field in the encoded message.

**Serialization** converts message values into bytes for sending. **Deserialization** converts received bytes back into values the program can use. Both ends use the schema to interpret the fields.

```mermaid
flowchart LR
    C["Client supplies UserRequest with user_id = u-42"] -->|Serialize using user.proto| P["Protobuf bytes"]
    P -->|Send over network| W["Server receives bytes"]
    W -->|Deserialize using user.proto| H["GetUser reads user_id = u-42"]
    H -->|Look up record| U["Stored user"]
    U -->|Return matching details| O["UserResponse"]
```

Packing an item for delivery and unpacking it at the destination is a useful analogy for serialization and deserialization. For data, these steps convert representations according to the schema while preserving the values. The gRPC libraries also serialize the response and deserialize it on the client.

## Files

```text
.
├── README.md
├── package.json          # Dependencies and npm scripts
├── package-lock.json     # Exact installed dependency versions
├── proto/user.proto      # gRPC method and message schema
├── users.js             # Shared user fixture and lookup map
├── rest-server.js       # GET /users/:id on HTTP/1.1
├── grpc-server.js       # user.UserService/GetUser on HTTP/2
├── measure-size.js      # JSON and Protobuf byte counts
├── verify.js            # Success, missing ID, and serialization checks
└── verification.md      # Recorded checks, load results, and recommendation
```

| Requirement | Responsible artifact | Observable acceptance check |
| --- | --- | --- |
| Retrieve the same user through both APIs | [users.js](users.js), [rest-server.js](rest-server.js), [grpc-server.js](grpc-server.js) | `u-42` returns matching values through both interfaces |
| Define the remote operation and message fields | [user.proto](proto/user.proto) | `GetUser` accepts `UserRequest` and produces the expected `UserResponse` |
| Handle missing records | Both server handlers | Unknown IDs produce HTTP `404` or gRPC `NOT_FOUND` |
| Measure equivalent encoded data | [measure-size.js](measure-size.js), [verify.js](verify.js) | Response fields match and byte counts agree with the live response and gRPC serializers |
| Compare latency and throughput under load | `wrk` and `ghz` commands below | Record duration, completed calls, percentiles, throughput, and errors for each run |

## Start the servers

Use Node.js 22 or newer with npm. Run the server and verification commands from `.LAB/5. gRPC vs. REST in Practice` in each terminal. For the load test, run the servers and tools in the same Linux environment. Windows users can open an Ubuntu terminal through Windows Subsystem for Linux (WSL) and use Linux Node.js in that terminal.

```bash
# Bash, from the lab folder. Install using the lockfile once.
node --version
npm ci
```

```bash
# Terminal A
npm run rest
```

```bash
# Terminal B
npm run grpc
```

The terminals should report that REST is listening on `127.0.0.1:3000` and gRPC on `127.0.0.1:50051`. In terminal C, run the checks while both are listening.

```bash
curl -i http://127.0.0.1:3000/users/u-42
curl -i http://127.0.0.1:3000/users/missing
npm test
npm run size
```

Expect HTTP `200` with the user and `404` with `{"error":"not_found"}`. The two automated tests call the live servers, verify every field, check missing IDs and an empty gRPC request, and compare the size script against the REST response and the gRPC library's serializers. The `npm` commands also work in Windows PowerShell as `npm.cmd` with native Node.js. Use `curl.exe` for the HTTP examples there.

## Compare message sizes

A **byte** is a unit of digital storage. Message size counts how many bytes carry the data. JSON includes written field names, while Protobuf identifies fields by their schema numbers. This helps make this particular Protobuf response smaller.

```mermaid
flowchart LR
    Values["One user ID and one user record"]
    Values -->|Encode as text| Json["JSON bytes"]
    Values -->|Encode using user.proto| Proto["Protobuf bytes"]
    Proto -->|Add 5 bytes per message| Grpc["gRPC message bytes"]
```

The actual REST `GET` has a zero-byte body because `u-42` is in the URL. The script also encodes `{"user_id":"u-42"}` as a reference JSON request so you can compare how both formats represent the same ID. The gRPC request contains six Protobuf bytes. `0A` identifies field 1 as a length-delimited value, `04` gives its length, and `75 2D 34 32` spells `u-42`. An empty input `{}` encodes to zero Protobuf bytes and the live server returns `NOT_FOUND` for it. [Proto3 language guide](https://protobuf.dev/programming-guides/proto3/)

The image's size script loads the schema with the default field naming, which converts `user_id` into `userId`. Passing the original `snake_case` object to that encoder silently drops the request ID and four response fields, `user_id`, `created_at`, `email_opt_in`, and `page_size`. This lab uses `keepCase: true` in both the server and the size script and verifies the sizes against the server's serializers.

Each gRPC message adds a fixed five-byte prefix, with one byte for the compression flag and four for its length. The size table excludes the REST URL, HTTP headers and trailers, HTTP/2 frame overhead, and transport overhead. Use a packet capture if you need total bytes on a connection. [gRPC HTTP/2 protocol](https://github.com/grpc/grpc/blob/master/doc/PROTOCOL-HTTP2.md)

The recorded measurements for a successful `u-42` lookup were as follows.

| Counted representation | Request bytes | Response bytes | Total bytes |
| --- | ---: | ---: | ---: |
| Actual REST GET bodies | 0 | 256 | 256 |
| gRPC messages including their prefixes | 11 | 139 | 150 |

### Check that the comparison carries the same data

Before comparing size or speed, verify that both APIs return every required field with matching values. A response containing only an ID does less work than one containing ID, name, and email. Its smaller size alone cannot establish how efficiently it carries a complete user record.

```mermaid
flowchart LR
    R["REST response"] -->|Parse JSON| C["Compare every field and value"]
    G["gRPC response"] -->|Decode Protobuf| C
    C -->|Matching complete records| P["Compare message sizes and performance"]
```

Comparing two deliveries requires checking their contents. A package containing one book weighs less than a package containing three books, even with identical packaging. Similarly, `verify.js` compares the complete decoded records, including preferences and all four tags, before its serialization checks establish that the size script matches the server's encoding.

## Run the load test

Install `wrk` and `ghz` in Ubuntu if they are missing. These Bash commands use the x86-64 `ghz` release from the lab image. On ARM64, use the matching archive and checksum from the release page. [wrk](https://github.com/wg/wrk) · [ghz v0.121.0 release](https://github.com/bojand/ghz/releases/tag/v0.121.0)

```bash
sudo apt update
sudo apt install wrk curl
mkdir -p _inspection/tools
(
  cd _inspection/tools &&
  curl -fsSLO https://github.com/bojand/ghz/releases/download/v0.121.0/ghz-linux-x86_64.tar.gz &&
  printf '%s  %s\n' 9ae3b93f2c46dac9136e29e81b4a1de8d4e56f092a6fe46884a25c9c83cb2324 ghz-linux-x86_64.tar.gz | sha256sum -c - &&
  tar -xzf ghz-linux-x86_64.tar.gz ghz
)
export PATH="$PWD/_inspection/tools:$PATH"
ghz --version
```

Run these Bash commands from the lab folder with both servers running. Let the first command finish before starting the second.

```bash
wrk --latency -t4 -c64 -d10s http://127.0.0.1:3000/users/u-42
ghz --insecure --proto ./proto/user.proto --call user.UserService/GetUser -d '{"user_id":"u-42"}' -c 64 -z 10s --duration-stop=wait --format summary 127.0.0.1:50051
```

`wrk` uses four threads and keeps 64 HTTP connections open. `ghz` uses 64 concurrent workers and multiplexes calls on one HTTP/2 connection by default. Both run for about 10 seconds. `ghz -z` controls duration and ignores `-n`, so the command uses duration alone. `--duration-stop=wait` lets in-flight gRPC calls finish at the end. [wrk options](https://github.com/wg/wrk#command-line-options) · [ghz options](https://ghz.sh/docs/options)

### Interpret latency and throughput

**Latency** is the time the client waits for a response, measured here in milliseconds (ms). Imagine starting a stopwatch when the client sends the request and stopping it when the response arrives.

```mermaid
sequenceDiagram
    participant C as Client
    participant S as Server
    Note over C: Start stopwatch
    C->>S: Request user u-42
    S->>S: Look up user
    S-->>C: Return user details
    Note over C: Stop stopwatch
```

Requests have different latencies. `p50` is the median, or the time at or below which roughly half the samples completed. `p99` is the time at or below which roughly 99% completed and helps describe slower requests. For example, if p50 is 10 ms and p99 is 100 ms, roughly half the requests finished within 10 ms and roughly 99% finished within 100 ms.

```mermaid
flowchart LR
    A["100 measured requests with p99 of 100 ms"] -->|About 99 requests| B["Finish within 100 ms"]
    A -->|About 1 request| C["Takes longer than 100 ms"]
```

These counts illustrate the percentile meaning approximately. In the first recorded gRPC run, p99 was 6.32 ms, meaning roughly 99% of measured calls completed within 6.32 ms.

**Throughput** counts completed requests per unit of time. Completing 1,000 requests in 10 seconds gives an average of 100 requests/s. Completing 2,000 in 10 seconds gives 200 requests/s.

```mermaid
flowchart LR
    C["Clients send requests"] -->|Submit work| S["Server processes requests"]
    S -->|Return responses| R["Count completed responses"]
    R -->|Divide by elapsed seconds| T["Average requests per second"]
```

In `wrk`, use `50%`, `99%`, `Requests/sec`, and the socket and HTTP error counts. In `ghz`, use the latency distribution, `Requests/sec`, and the status distribution. Compare runs with the same input, concurrency, and duration. The tools, libraries, HTTP versions, connection patterns, and local machine all affect the observed results.

The November 15, 2026 measurements recorded median throughput across three runs of 11,795.19 requests/s for REST and 26,223.05 requests/s for gRPC. The median of the three p99 values was 10.29 ms for REST and 6.32 ms for gRPC. These are historical observations on the lab machine. See the [recorded comparison and recommendation](verification.md) for each run and its limitations.

## Apply the design to a book lookup

The lesson's independent exercise applied the same design to books. This is an illustrative service design. The implemented lab stores users. Assume the proposed book service contains this record.

```json
{
  "book_id": "b-42",
  "title": "The Hobbit",
  "author": "J. R. R. Tolkien"
}
```

```mermaid
flowchart LR
    C["Client wants a book"] -->|GET /books/b-42| R["REST endpoint"]
    C -->|GetBook with book_id = b-42| G["gRPC method"]
    R -->|Look up ID| B["Stored book"]
    G -->|Look up ID| B
```

| Design detail | REST | gRPC |
| --- | --- | --- |
| Input | `b-42` in `GET /books/b-42` | `GetBook` with `book_id: "b-42"` |
| Success | HTTP `200` with JSON | gRPC `OK` with `BookResponse` |
| Output fields | `book_id`, `title`, `author` | Matching fields and values |
| Missing book | HTTP `404` with `{"error":"book_not_found"}` | gRPC `NOT_FOUND` |

The proposed contract defines a text ID and a response with all three book fields.

```protobuf
syntax = "proto3";

service BookService {
  rpc GetBook(BookRequest) returns (BookResponse);
}

message BookRequest {
  string book_id = 1;
}

message BookResponse {
  string book_id = 1;
  string title = 2;
  string author = 3;
}
```

The original exercise supplied only `b-7`, titled `Learning Systems` by `Mina`. Using that original fixture, a request for `b-42` should return the missing-book outcome. A successful lookup of the alternative book above requires storing its record first. An ID in a request identifies what to search for, and the stored data determines whether the search succeeds.

Before benchmarking this proposed service, fetch the same stored book through both interfaces and compare every decoded field and value. That acceptance check carries the user lab's comparison method into the new domain.

## Troubleshooting and cleanup

- If a client reports connection refused, confirm that its server printed its listening address and that both commands are running in the same environment.
- If you see `EADDRINUSE`, find the process already using port `3000` or `50051`. Stop it only if it is your earlier lab instance, then restart that server.
- If `ghz` reports `NOT_FOUND` for the sample call, check the exact method name, JSON quoting, and `user_id` value. The load commands are written for Bash.
- The listeners are for a local exercise. Before exposing a service to other machines, configure Transport Layer Security (TLS) and access controls. Shut down both server terminals with `Ctrl+C` after the test.
