
export interface Transcription {
  text: string;
  isModel: boolean;
}

export enum RobotState {
  IDLE = 'IDLE',
  LISTENING = 'LISTENING',
  SPEAKING = 'SPEAKING',
  ERROR = 'ERROR'
}
