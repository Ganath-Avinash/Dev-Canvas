import client from 'prom-client';

export const registry = new client.Registry();
client.collectDefaultMetrics({ register: registry });

export const wsConnections = new client.Gauge({
  name: 'dc_ws_connections', help: 'Open WebSocket connections', registers: [registry],
});
export const messages = new client.Counter({
  name: 'dc_messages_total', help: 'Messages by class and limiter outcome',
  labelNames: ['tenant', 'class', 'outcome'], registers: [registry],
});
export const limiterLatency = new client.Histogram({
  name: 'dc_limiter_decision_seconds', help: 'Time to get a limiter decision',
  buckets: [0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.1], registers: [registry],
});
