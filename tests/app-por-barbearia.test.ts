import {describe,it,expect,beforeEach} from 'vitest';
import {clientContext,rememberClientShop} from '../src/lib/client-context';

function fakeStorage(){const m=new Map<string,string>();return {getItem:(k:string)=>m.get(k)??null,setItem:(k:string,v:string)=>void m.set(k,v),removeItem:(k:string)=>void m.delete(k),clear:()=>m.clear(),key:()=>null,length:0};}

describe('cada app instalado abre a propria barbearia',()=>{
 beforeEach(()=>{
  (globalThis as {localStorage?:unknown}).localStorage=fakeStorage();
  (globalThis as {sessionStorage?:unknown}).sessionStorage=fakeStorage();
 });
 it('janela do app da PK continua na PK mesmo depois de abrir o app do Joao',()=>{
  rememberClientShop('barbeariapk');            // janela do app PK
  localStorage.setItem('fio-client-shop-v1','barbearia-joao'); // outro app gravou na memoria compartilhada
  expect(clientContext('/client/agenda','')).toBe('barbeariapk');
 });
 it('o endereco com ?shop= sempre manda',()=>{
  rememberClientShop('barbeariapk');
  expect(clientContext('/login','?shop=barbearia-joao&audience=client')).toBe('barbearia-joao');
 });
});
