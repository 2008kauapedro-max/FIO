import {Component,type ReactNode} from 'react';
import {reportError} from '../lib/error-report';

// Se uma tela quebrar, mostra uma mensagem amigavel em vez de tela branca e avisa o painel.
export class ErrorBoundary extends Component<{children:ReactNode},{failed:boolean}>{
 state={failed:false};
 static getDerivedStateFromError(){return {failed:true};}
 componentDidCatch(error:unknown){reportError(error);}
 render(){
  if(!this.state.failed)return this.props.children;
  return <div className="app-crash" role="alert">
   <div className="app-crash-card">
    <img src="/FIOlogo+nome/Branco.png" alt="FIO" width={96}/>
    <h1>Algo deu errado nesta tela</h1>
    <p>Já avisamos a equipe do FIO. Toque em recarregar para continuar de onde parou.</p>
    <button className="primary" onClick={()=>location.reload()}>Recarregar</button>
    <a href="/login">Voltar ao início</a>
   </div>
  </div>;
 }
}
