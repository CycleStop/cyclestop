import type { VoiceDraft } from '../shared/desktopVoice'
/** Host-owned unsent drafts. Never retries a submitted/unknown execution. */
export class VoiceDraftQueue {
 private items:VoiceDraft[]=[]
 private generation=0
 private dispatching=false
 constructor(private readonly options:{ready():boolean;send(text:string):Promise<void>;changed():void;confirmed():boolean}){}
 snapshot(){return structuredClone(this.items)}
 clear(){this.generation++;this.items=[];this.dispatching=false;this.options.changed()}
 enqueue(id:string,text:string){
  if(this.items.some(item=>item.id===id))return
  if(!text.trim()||Buffer.byteLength(text)>4096)throw Error('INVALID_VOICE_DRAFT')
  if(this.items.length>=20)throw Error('VOICE_QUEUE_FULL')
  this.items.push({id,text,state:'queued'});this.options.changed();this.drain()
 }
 edit(id:string,text?:string){
  const item=this.items.find(item=>item.id===id);if(!item||!['queued','editing'].includes(item.state))return
  if(text===undefined)item.state='editing'
  else {if(!text.trim()||Buffer.byteLength(text)>4096)throw Error('INVALID_VOICE_DRAFT');item.text=text;item.state='queued'}
  this.options.changed();this.drain()
 }
 drop(id:string){this.items=this.items.filter(item=>item.id!==id||['submitting','unconfirmed'].includes(item.state));this.options.changed();this.drain()}
 pause(){for(const item of this.items)item.state=item.state==='submitting'?'unconfirmed':item.state==='unconfirmed'?'unconfirmed':'paused';this.options.changed()}
 drain(){
  if(this.dispatching||!this.options.ready()||this.items.some(item=>item.state==='unconfirmed'))return
  const item=this.items[0];if(!item||item.state!=='queued')return
  const generation=this.generation;this.dispatching=true;item.state='submitting';this.options.changed()
  void (async()=>{
   try{await this.options.send(item.text);if(generation!==this.generation)return;if(!this.options.confirmed()){this.pause();return}this.items=this.items.filter(value=>value!==item)}
   catch{if(generation===this.generation)this.pause()}
   finally{if(generation===this.generation){this.dispatching=false;this.options.changed();this.drain()}}
  })()
 }
}
