import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const whatsappToken = Deno.env.get("WHATSAPP_TOKEN") ?? "";
const phoneNumberId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID") ?? "";

const supabase = createClient(supabaseUrl, serviceRoleKey);

function onlyDigits(value: string) {
  return value.replace(/\D/g, "");
}

async function sendWhatsApp(to: string, body: string) {
  const response = await fetch(`https://graph.facebook.com/v20.0/${phoneNumberId}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${whatsappToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to,
      type: "text",
      text: {
        preview_url: false,
        body
      }
    })
  });

  if (!response.ok) {
    throw new Error(await response.text());
  }
}

Deno.serve(async () => {
  if (!whatsappToken || !phoneNumberId) {
    return Response.json({ error: "WhatsApp Cloud API não configurada." }, { status: 400 });
  }

  const today = new Date().toISOString().slice(0, 10);
  const { data: installments, error } = await supabase
    .from("installments")
    .select("id,user_id,loan_id,client_id,amount,due_date,status,clients(name,phone)")
    .in("status", ["pendente", "atraso"])
    .lte("due_date", today)
    .order("due_date", { ascending: true });

  if (error) {
    return Response.json({ error: error.message }, { status: 400 });
  }

  let sent = 0;
  const failures: string[] = [];

  for (const installment of installments ?? []) {
    const client = Array.isArray(installment.clients)
      ? installment.clients[0]
      : installment.clients;

    if (!client?.phone) {
      continue;
    }

    const { data: pix } = await supabase
      .from("pix_settings")
      .select("pix_key,pix_name")
      .eq("user_id", installment.user_id)
      .maybeSingle();

    const { data: template } = await supabase
      .from("message_templates")
      .select("content")
      .eq("user_id", installment.user_id)
      .eq("type", "cobranca")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    const body = (template?.content ?? "Olá, {{client_name}}. Sua parcela de R$ {{amount}} vence hoje. PIX: {{pix_key}}.")
      .replaceAll("{{client_name}}", client.name)
      .replaceAll("{{amount}}", String(installment.amount))
      .replaceAll("{{pix_key}}", pix?.pix_key ?? "")
      .replaceAll("{{pix_name}}", pix?.pix_name ?? "");

    try {
      await sendWhatsApp(onlyDigits(client.phone), body);
      sent += 1;

      await supabase.from("whatsapp_logs").insert({
        user_id: installment.user_id,
        client_id: installment.client_id,
        loan_id: installment.loan_id,
        message_type: "cobranca",
        status: "enviado",
        sent_at: new Date().toISOString()
      });
    } catch (sendError) {
      const message = sendError instanceof Error ? sendError.message : "Erro desconhecido";
      failures.push(message);

      await supabase.from("whatsapp_logs").insert({
        user_id: installment.user_id,
        client_id: installment.client_id,
        loan_id: installment.loan_id,
        message_type: "cobranca",
        status: "erro",
        response_text: message
      });
    }
  }

  return Response.json({
    ok: true,
    sent,
    failed: failures.length,
    failures
  });
});
