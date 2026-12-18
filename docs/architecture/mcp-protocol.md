# MCP protocol

How `argos serve` speaks the Model Context Protocol, and what happens between it and the service. For what each tool does, see the [tools reference](../api/mcp-tools-reference.md).

## Two protocols

```text
client ── MCP, stdio ── argos serve ── private protocol ── service
```

The client starts `argos serve` and talks MCP to it over stdin and stdout. `argos serve` is thin: it lists the tools, passes calls on and returns the answer. It has no settings, no credentials and no database driver in use.

That gives every client its own process without giving every client its own copy of the rules.

## What Argos implements

| Part of MCP | In Argos |
| --- | --- |
| Transport | stdio only |
| Tools | Eight, the same for every client |
| Cancellation | Yes. It cancels the statement too |
| Resources, prompts, sampling | No |

There is no HTTP transport. It would need authentication and a network port, and Argos is made for one person on one machine.

The list of tools is fixed. A refused operation stays in the list, so the list does not reveal what a profile allows.

## Life of a connection

1. The client starts `argos serve` with the options from its registration.
2. `argos serve` connects to the service of the home, or starts it and waits up to five seconds.
3. The client and the server exchange the normal MCP `initialize`.
4. Calls go back and forth.
5. When the client closes stdin, everything it still had running is cancelled.

If the service stops in between, `argos serve` does not connect again. Every call then answers with an error until the client restarts it. That is deliberate: a statement whose answer got lost may have been executed, and sending it again could write twice.

Nothing but protocol messages goes to stdout. If starting fails, the explanation is on stderr, and the client shows it in its log.

## A call

```json
{
  "jsonrpc": "2.0",
  "id": 7,
  "method": "tools/call",
  "params": {
    "name": "sql_query",
    "arguments": {
      "database": "shop",
      "query": "SELECT id, total FROM orders WHERE id = ?",
      "params": [42]
    }
  }
}
```

```json
{
  "jsonrpc": "2.0",
  "id": 7,
  "result": {
    "content": [
      {
        "type": "text",
        "text": "{\"rows\":[{\"id\":42,\"total\":99.5}],\"transformed\":[],\"rowCount\":1,\"truncated\":false,\"elapsedMs\":3}"
      }
    ],
    "isError": false
  }
}
```

A refused or failed statement is a normal result with `isError` set to true. JSON-RPC errors are only for a message that is not valid MCP. [Error messages](../api/error-codes.md) lists the texts.

## Waiting for approval

A call that needs approval stays open until you decide, two minutes at most. The client sees a slow tool. If the client has a shorter time limit, it cancels the call and the request disappears from your queue. Claude Code shows the waiting request in the pane.

There is no message through which a client can approve. The decision comes over a different connection, from a terminal, after a private review.

## The private protocol

Between `argos serve` and the service goes one JSON object per line.

| Step | Message |
| --- | --- |
| The service greets | `version` and `serviceId` |
| The client asks | `version`, `id`, `op`, `input` |
| The service answers | `version`, `id` and `result` or `error` |
| The client cancels | `version` and `cancel` with the ID |

A message can be at most 1 MiB. Anything that does not have exactly these fields closes the connection. An error is one of a few fixed words, such as `stale` or `locked`, so no text from a driver can get out this way.

Each call carries the sequence number of the settings the client knows. If it is out of date, the service refuses with `stale`. A call never runs under settings that changed while it was on its way.

This protocol is internal. It changes when Argos needs it to, and both sides come from the same package.

## Try it yourself

The MCP Inspector starts any stdio server:

```sh
npx @modelcontextprotocol/inspector argos serve
```

Use a home with test data, because the tools really run. [Development setup](../development/development-setup.md) describes a disposable one.
