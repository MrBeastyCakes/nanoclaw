import { EventEmitter } from 'events';

export interface SpecialistStartEvent {
  model: string;
  group: string;
}

export interface SpecialistDoneEvent {
  model: string;
  group: string;
  preview: string;
}

class TypedBus extends EventEmitter {
  emitSpecialistStart(data: SpecialistStartEvent) {
    this.emit('specialist_start', data);
  }
  emitSpecialistDone(data: SpecialistDoneEvent) {
    this.emit('specialist_done', data);
  }
}

export const bus = new TypedBus();
