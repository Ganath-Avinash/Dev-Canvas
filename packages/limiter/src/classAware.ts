import type { AdmitRequest, AdmitResult, Limiter } from './types';

/**
 * Class-aware admission. Presence (cursors) is cheap, frequent and replaceable, so it
 * gets its own small budget and can never use up the capacity that document operations
 * need. Document operations and control messages go to the main limiter.
 * Presence that is over its budget is simply dropped (the next update supersedes it).
 */
export class ClassAwareLimiter implements Limiter {
  readonly name: string;
  constructor(private main: Limiter, private presence: Limiter) { this.name = `class-aware(${main.name})`; }

  admit(req: AdmitRequest): Promise<AdmitResult> {
    return req.class === 'presence' ? this.presence.admit(req) : this.main.admit(req);
  }
}
