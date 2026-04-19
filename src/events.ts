import { EventEmitter } from 'events';

export interface SpecialistEvent {
  model: string;
}

class NanoclawBus extends EventEmitter {}
export const bus = new NanoclawBus();
