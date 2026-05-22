alter table public.message_templates
drop constraint if exists message_templates_type_check;

alter table public.message_templates
add constraint message_templates_type_check
check (
  type in (
    'cobranca',
    'atraso',
    'pix',
    'confirmacao_pagamento',
    'confirmacao_midia',
    'lembrete_amigavel',
    'aviso_final',
    'resposta'
  )
);
