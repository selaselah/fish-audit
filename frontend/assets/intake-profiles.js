const IntakeProfiles = [
  {key:'contract',id:'cn-contract-performance/v1',label:'合同履约与分期',documents:['合同','验收单','注明期次的付款回单'],
    checks:['合同签章与生效','交付范围与验收质量','各期付款条件'],
    note:'按本次申请的期次附上合同条款、验收单及相关凭证。分批交付时附相应批次的验收单，已付款的期次可附回单。'},
  {key:'purchase',id:'cn-procurement-full-settlement/v1',label:'采购与付款',documents:['采购合同','验收单','发票','付款回单'],
    checks:['合同与验收','发票身份与抬头','全额结算勾稽'],
    note:'核对合同签署、交付验收与付款约定，并勾稽发票及全额结算资料。'},
  {key:'travel',id:'cn-travel-reimbursement/v1',label:'差旅报销',documents:['差旅报销单','具名发票'],
    checks:['报销人与票据','行程及发生日期','申请金额'],
    note:'按一份差旅报销单和所附具名发票勾稽，检查票号、实际发生日期和申请金额。'},
  {key:'payment',id:'cn-bank-contract-payment/v1',label:'付款回单核对',documents:['一份合同','一张银行回单'],
    checks:['收款账户','重复流水','分期累计付款'],
    note:'已有实付凭证时，附上标明收款人、金额及期次的回单与对应合同。涉及多个收款人的，逐行填写本次金额及收款依据。'}
];

function requestedIntakeProfile() {
  const key=new URLSearchParams(location.search).get('new');
  return IntakeProfiles.find(profile=>profile.key===key);
}
