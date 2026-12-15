import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DEFAULT, validateConfig } from './config.mjs';
import {retainRequestLogs} from '../extension/request-log-retention.js';
export class Store {
  constructor(dir) {
    this.dir = dir; fs.mkdirSync(dir,{recursive:true,mode:0o700});
    const keyPath=path.join(dir,'vault.key');
    if (!fs.existsSync(keyPath)) fs.writeFileSync(keyPath,crypto.randomBytes(32),{mode:0o600});
    this.key=fs.readFileSync(keyPath);
    this.file=path.join(dir,'state.json');
    this.state=fs.existsSync(this.file)?JSON.parse(fs.readFileSync(this.file)): {config:structuredClone(DEFAULT),secrets:{},jobs:[],notifications:[],contests:[],plan:null,usage:{},disabledProviders:{},providerHealth:{},providerActivity:null,leetcodeDailyCompletion:{},adminToken:process.env.ADMIN_TOKEN||crypto.randomBytes(32).toString('hex')};
    this.state.providerHealth ||= {};
    this.state.leetcodeDailyCompletion ||= {};
    this.state.dailyProgress||={};this.state.dailyReadiness||={};this.state.providerCooldowns||={};
    const sourceHash=crypto.createHash('sha256').update(JSON.stringify(DEFAULT)).digest('hex');
    const needsCoarenaMigration=!this.state.config.models?.coarena;
    // Updates may add defaults, but must preserve saved times and models.
    this.state.config={...structuredClone(DEFAULT),...this.state.config,
      models:{...DEFAULT.models,...this.state.config?.models},
      leetcode:{...DEFAULT.leetcode,...this.state.config?.leetcode}};
    if(needsCoarenaMigration&&Array.isArray(this.state.config.providerOrder)&&!this.state.config.providerOrder.includes('coarena')){
      this.state.config.providerOrder.push('coarena');
    }
    this.state.configSourceHash=sourceHash;
    if (process.env.ADMIN_TOKEN) this.state.adminToken=process.env.ADMIN_TOKEN;
    this.state.config=validateConfig(this.state.config);
    if(!this.pruneRequestLogs())this.save();
  }
  pruneRequestLogs(now){
    const rows=this.state.requestLogs||[];
    const retained=retainRequestLogs(rows,this.state.config.requestLogRetention,600,now);
    if(retained===rows)return false;
    this.state.requestLogs=retained;
    try{this.save();}
    catch(error){this.state.requestLogs=rows;throw error;}
    return true;
  }
  save() { fs.writeFileSync(this.file+'.tmp',JSON.stringify(this.state,null,2),{mode:0o600}); fs.renameSync(this.file+'.tmp',this.file); }
  encrypt(value) { const iv=crypto.randomBytes(12), c=crypto.createCipheriv('aes-256-gcm',this.key,iv); return Buffer.concat([iv,c.update(value),c.final(),c.getAuthTag()]).toString('base64'); }
  decrypt(value) { const b=Buffer.from(value,'base64'),d=crypto.createDecipheriv('aes-256-gcm',this.key,b.subarray(0,12)); d.setAuthTag(b.subarray(-16)); return Buffer.concat([d.update(b.subarray(12,-16)),d.final()]).toString(); }
  secret(name) { if (this.state.secrets[name]) return this.decrypt(this.state.secrets[name]); return process.env[`${name.toUpperCase()}_API_KEY`] || ''; }
  setSecret(name,value) { if (value) this.state.secrets[name]=this.encrypt(value); else delete this.state.secrets[name]; delete this.state.disabledProviders[name]; delete this.state.providerHealth[name];delete this.state.providerCooldowns[name];this.state.dailyReadiness={}; this.save(); }
  providerResult(name,status,reason='') { this.state.providerHealth[name]={status,reason,checkedAt:new Date().toISOString()}; this.save(); }
  publicState() {
    const {config,jobs,notifications,contests,plan,usage,disabledProviders,providerHealth,providerActivity}=this.state;
    return {config,jobs,notifications,contests,plan,usage,disabledProviders,providerHealth,providerActivity,providerCooldowns:this.state.providerCooldowns,providers:{...Object.fromEntries([...['groq','gemini','coarena'],...Object.keys(config.modelEntries)].map(p=>[p,{configured:!!this.secret(p),model:config.modelEntries[p]?.model||config.models[p]}])),local:{configured:!!config.localAI.enabled&&!!config.localAI.model,model:config.localAI.model}}};
  }
}
