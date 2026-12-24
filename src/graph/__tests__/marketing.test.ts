import {describe,it,expect,vi,afterEach} from 'vitest';
import {marketingStep,PECAS_NAO_LIBERADAS,DOSSIE_NAO_LIBERADO} from '../marketing';
const base={orgId:'fixture',text:'marketing imóvel property-1 template minimal arte',messageId:'fixture-message-id',now:Date.now(),canWrite:true,policy:['marketing.read','marketing.generate'],pending:null};
afterEach(()=>vi.unstubAllEnvs());
describe('marketing deterministic confirmation',()=>{
 it('is inert with flag off',async()=>{expect(await marketingStep(base,async()=>null)).toBeNull();});
 it('prepares official source and binds explicit subsequent confirmation to digest',async()=>{
  vi.stubEnv('MAX_ROLLOUT_ORGS',JSON.stringify({fixture:['marketing']}));vi.stubEnv('MAX_MARKETING','true');const calls:string[]=[];
  const action=async(verb:string,args:Record<string,unknown>)=>{calls.push(verb);if(verb==='marketing.prepare')return {status:200,body:{briefId:'brief-1',confirmationDigest:'a'.repeat(64),expiresAt:new Date(base.now+60000).toISOString(),snapshot:{copy:'Apartamento de 2 quartos',template:'Minimal',modality:'artwork',quotaUnits:1}}};expect(args.confirmationDigest).toBe('a'.repeat(64));return {status:200,body:{job:{id:'job-1',state:'succeeded',artifacts:[]}}};};
  const prepared=await marketingStep(base,action);expect(prepared?.pending?.briefId).toBe('brief-1');expect(calls).toEqual(['marketing.prepare']);
  const generated=await marketingStep({...base,text:'sim',messageId:'confirm-message-id',pending:prepared!.pending},action);expect(generated?.pending?.jobId).toBe('job-1');expect(calls).toEqual(['marketing.prepare','marketing.generate']);expect(generated?.reply).toContain('pronta');
 });
 it('opens an editable authenticated draft after visible property selection',async()=>{
  vi.stubEnv('MAX_ROLLOUT_ORGS',JSON.stringify({fixture:['marketing']}));vi.stubEnv('MAX_MARKETING','true');const verbs:string[]=[];
  const action=async(verb:string,args:Record<string,unknown>)=>{verbs.push(verb);if(verb==='marketing.options')return {status:200,body:{templates:[{id:'template-internal',name:'Minimal'}]}};if(verb==='property.list')return {status:200,body:{items:[{id:'property-internal',tipo:'apartamento',bairro:'Centro',cidade:'São Paulo',dormitorios:2}],truncated:false}};if(verb==='marketing.draft_proposals')return {status:200,body:{outcome:'unsupported',message:'x',studioPath:'/marketing?draft=draft-2'}};expect(args.propertyId).toBe('property-internal');return {status:200,body:{id:'draft-2',version:1,format:'card',studioPath:'/marketing?draft=draft-2'}};};
  const choose=await marketingStep({...base,text:'Quero uma arte para anunciar um imóvel'},action);expect(choose?.reply).toContain('1.');expect(choose?.reply).not.toContain('property-internal');
  const preview=await marketingStep({...base,text:'1',pending:choose!.pending},action);expect(preview?.reply).toContain('/marketing?draft=draft-2');expect(verbs).toEqual(['property.list','marketing.draft_create','marketing.draft_proposals']);
 });
 it('expires confirmation and does not treat unrelated turn as approval',async()=>{
  vi.stubEnv('MAX_ROLLOUT_ORGS',JSON.stringify({fixture:['marketing']}));vi.stubEnv('MAX_MARKETING','true');let calls=0;const action=async()=>{calls++;return null;};
  const pending={briefId:'brief',confirmationDigest:'a'.repeat(64),expiresAt:base.now-1,summary:'fixture'};
  expect((await marketingStep({...base,text:'sim',pending},action))?.pending).toBeNull();expect(calls).toBe(0);
  expect((await marketingStep({...base,text:'como está minha proposta?',pending:{...pending,expiresAt:base.now+10000}},action))?.pending).toBeNull();expect(calls).toBe(0);
 });
 it('never repeats an unknown generation as a fresh paid request',async()=>{
  vi.stubEnv('MAX_ROLLOUT_ORGS',JSON.stringify({fixture:['marketing']}));vi.stubEnv('MAX_MARKETING','true');const pending={briefId:'brief',confirmationDigest:'a'.repeat(64),expiresAt:base.now+10000,summary:'fixture'};
  const r=await marketingStep({...base,text:'sim',pending},async()=>null);expect(r?.pending).toBeNull();expect(r?.reply).toContain('incerto');
 });
 it('answers a clear piece or dossier request with a fixed sentence when marketing is off',async()=>{
  let calls=0;const action=async()=>{calls++;return null;};
  for(const text of ['quero fazer uma arte de um imóvel','Cria um card pro apto do Jardim','preciso de um post desse imóvel','gera um carrossel da casa','Quero uma arte pra divulgar o apartamento','faça um story do imóvel do Centro','queria criar um post'])expect((await marketingStep({...base,text},action))?.reply).toBe(PECAS_NAO_LIBERADAS);
  const dossie=await marketingStep({...base,text:'quero gerar meu dossiê para um proprietário'},action);
  expect(dossie).toEqual({reply:DOSSIE_NAO_LIBERADO,pending:null,event:'marketing_not_enabled'});expect(calls).toBe(0);
 });
 it('stays inert with marketing off when the turn is not a piece request',async()=>{
  for(const text of ['bom dia','não quero arte nenhuma','manda o vídeo da visita pro cliente','qual o status do anúncio do imóvel?','quero ver os imóveis do Jardim','faz tempo que não vendo nada','o dossiê do inquilino chegou?','1','preciso enviar o post pro proprietário','quero mandar o story da visita pro cliente','quero ver o card do cliente no crm','quero cancelar o card','preparar os documentos pra arte final','o gerente pediu o post do apto','Fazenda com post de luz','Montei o post já','a criança gostou do card','quero uma proposta com arte'])expect(await marketingStep({...base,text},async()=>null)).toBeNull();
 });
 it('keeps the fixed sentence out of an org with marketing on',async()=>{
  vi.stubEnv('MAX_ROLLOUT_ORGS',JSON.stringify({fixture:['marketing']}));vi.stubEnv('MAX_MARKETING','true');
  const r=await marketingStep({...base,text:'quero fazer uma arte de um imóvel'},async(verb)=>verb==='property.list'?{status:200,body:{items:[{id:'p1',tipo:'Apartamento'}]}}:null);
  expect(r?.reply).not.toBe(PECAS_NAO_LIBERADAS);
 });
});
