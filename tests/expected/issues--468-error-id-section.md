```json
{
  "title": "Designing Resilient RPC Clients",
  "author": "",
  "site": "example.com",
  "published": ""
}
```

## Overview

Remote procedure calls look like local function calls in application code, which makes it easy to forget that every invocation traverses an unreliable network. A client library that hides transport details without exposing deadlines, cancellation, and backpressure can turn a brief downstream slowdown into a cascading outage across dependent services.

Well-behaved clients enforce strict request budgets from the entry point of a request all the way to leaf storage calls. Propagating remaining deadline budgets ensures that downstream servers stop working on requests whose callers have already timed out, freeing CPU and database connections for live traffic.

## Connection pooling

Reusing persistent connections avoids repeated handshake latency and reduces ephemeral port exhaustion under high concurrency. Pool limits should be sized to match server capacity rather than left unbounded, because opening thousands of simultaneous sockets during a traffic spike amplifies tail latency and degrades throughput for every caller.

Health checks and idle connection timeouts keep pools clean when backend instances rotate during rolling deployments. Combined with client-side load balancing across multiple availability zones, pooled connections maintain steady performance even while individual nodes restart.

## Error handling

Distinguish transient transport failures from permanent application errors before scheduling a retry. Retrying validation failures or permission denials wastes capacity and adds noise to error dashboards, whereas retrying connection resets with exponential backoff and full jitter helps clients recover smoothly after brief blips.

Cap retry budgets as a small fraction of total request volume so that a struggling backend is never overwhelmed by retry storms from healthy callers.