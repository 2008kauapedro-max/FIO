// QUEM RESPONDE PELO FIO. Mude so aqui quando abrir o CNPJ:
// responsavel -> razao social da empresa; documento -> 'CNPJ 00.000.000/0001-00'.
export const COMPANY={
 responsavel:'Pedro Kauã',
 documento:'',
 email:'usefiooficial@gmail.com'
};
export const companyLine=()=>COMPANY.documento?`${COMPANY.responsavel}, ${COMPANY.documento}`:COMPANY.responsavel;
