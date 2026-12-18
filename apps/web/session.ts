import { BehaviorSubject, Subject, Subscription } from 'rxjs';
import { createActor } from 'xstate';
import type { ContractQuote, MarketEvent, MarketSource } from '@tommy/contracts';
import { indexSignals } from '@tommy/index-engine/signals';
import { candidateMachine } from '@tommy/options/machine';
import { moneyness, select } from '@tommy/options/select';

export class DevIntentLog {
  readonly entries: {token: number; at: number; side: 'BUY'; units: number; limitPaise: number}[] = [];
  record(quote: ContractQuote) {
    this.entries.push({token: quote.token, at: quote.at, side: 'BUY', units: quote.lot, limitPaise: quote.ask});
  }
}

const initial = {state: 'Ready', events: 0, intents: 0, message: 'Waiting for manual Start', updates: [] as string[]};

export class ObservationSession {
  readonly view = new BehaviorSubject(initial);
  private subscription = new Subscription();
  private readonly source: MarketSource | undefined;
  private readonly index: string;
  private readonly budget: number;
  private readonly intents: DevIntentLog | undefined;

  constructor(source: MarketSource | undefined, index: string, budget: number, intents?: DevIntentLog) {
    this.source = source;
    this.index = index;
    this.budget = budget;
    this.intents = intents;
  }

  start() {
    if (!this.source || this.view.value.state === 'Observing') return;
    const subscriptions = this.subscription = new Subscription();
    const stream = new Subject<MarketEvent>();
    const quotes = new Map<number, ContractQuote>();
    const actor = createActor(candidateMachine).start();
    let reserved = 0;
    if (this.intents) this.intents.entries.length = 0;
    this.view.next({...initial, state: 'Observing'});
    this.update('Observation started');
    subscriptions.add(() => actor.stop());
    subscriptions.add(() => stream.complete());
    subscriptions.add(indexSignals(stream, this.index).subscribe(signal => {
      actor.send({type: 'index', signal});
      this.update(`Underlying ${signal.index}: ${signal.right} candidate`);
    }));
    subscriptions.add(this.source.events$.subscribe({
      next: event => {
        this.view.next({...this.view.value, events: this.view.value.events + 1});
        stream.next(event);
        if (event.kind === 'gap') {
          actor.send({type: 'gap'});
          quotes.clear();
          this.update('Feed gap; warm-up reset');
          return;
        }
        if (event.kind !== 'option' || event.quote.index !== this.index || !this.intents) return;
        quotes.set(event.quote.token, event.quote);
        const state = actor.getSnapshot();
        const signal = state.context.signal;
        if (!state.matches('Validating') || !signal) return;
        const quote = select(signal, [...quotes.values()], this.budget - reserved, event.quote.at);
        if (!quote) return;
        actor.send({type: 'used'});
        reserved += quote.ask * quote.lot;
        this.intents.record(quote);
        this.update(`Dev intent: BUY ${signal.right} ${moneyness(signal, quote)} token ${quote.token}`);
      },
      error: () => this.finish('Source failed'),
      complete: () => this.finish('Source complete')
    }));
  }

  stop() {
    if (this.view.value.state === 'Observing') this.finish('Stopped by operator');
  }

  private finish(message: string) {
    this.subscription.unsubscribe();
    this.view.next({...this.view.value, state: 'Stopped'});
    this.update(message);
  }

  private update(message: string) {
    const view = this.view.value;
    this.view.next({...view, message, intents: this.intents?.entries.length ?? 0, updates: [...view.updates.slice(-9), message]});
  }
}
