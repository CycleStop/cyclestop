export type VoiceDraft = {id:string;text:string;state:'queued'|'editing'|'submitting'|'unconfirmed'|'paused'}
export type DesktopVoiceState = {enabled:boolean;outputEnabled:boolean;playback:'idle'|'preparing'|'playing'|'completed'|'error';playbackError?:string;error?:string;capture:null|{id:string;state:'recording'|'recognizing';startedAt:number;text:string};queue:VoiceDraft[]}
