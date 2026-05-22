import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const whatsappToken = Deno.env.get("WHATSAPP_TOKEN") ?? "";
const phoneNumberId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID") ?? "";

const supabase = createClient(supabaseUrl, supabaseAnonKey);

type BatchRequest = {
  user_id: string;
  date?: string;
  include_overdue?: boolean;
};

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

Deno.serve(async (request) => {
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  if (!whatsappToken || !phoneNumberId) {
    return Response.json({ error: "WhatsApp Business API não configurada." }, { status: 400 });
  }

  const payload = (await request.json()) as BatchRequest;
  const targetDate = payload.date ?? new Date().toISOString().slice(0, 10);
  const statuses = payload.include_overdue ? ["pendente", "atraso"] : ["pendente"];

  const query = supabase
    .from("installments")
    .select("id,user_id,loan_id,client_id,amount,due_date,status,clients(id,name,phone)")
    .eq("user_id", payload.user_id)
    .in("status", statuses)
    .order("due_date", { ascending: true });

  const { data: installments, error } = payload.include_overdue
    ? await query.lte("due_date", targetDate)
    : await query.eq("due_date", targetDate);

  if (error) {
    return Response.json({ error: error.message }, { status: 400 });
  }

  const { data: template } = await supabase
    .from("message_templates")
    .select("content")
    .eq("user_id", payload.user_id)
    .eq("type", "cobranca")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const { data: pix } = await supabase
    .from("pix_settings")
    .select("pix_key,pix_name,bank_name")
    .eq("user_id", payload.user_id)
    .maybeSingle();

  let sent = 0;
  const errors: string[] = [];

  for (const installment of installments ?? []) {
    const client = Array.isArray(installment.clients)
      ? installment.clients[0]
      : installment.clients;

    if (!client?.phone) {
      errors.push(`Cliente sem telefone: ${installment.client_id}`);
      continue;
    }

    const body = (template?.content ?? "Olá, {{client_name}}. Sua cobrança de R$ {{amount}} está em aberto. PIX: {{pix_key}}.")
      .replaceAll("{{client_name}}", client.name)
      .replaceAll("{{amount}}", String(installment.amount))
      .replaceAll("{{pix_key}}", pix?.pix_key ?? "")
      .replaceAll("{{pix_name}}", pix?.pix_name ?? "")
      .replaceAll("{{bank_name}}", pix?.bank_name ?? "");

    try {
      await sendWhatsApp(onlyDigits(client.phone), body);
      sent += 1;

      await supabase.from("whatsapp_logs").insert({
        user_id: payload.user_id,
        client_id: installment.client_id,
        loan_id: installment.loan_id,
        message_type: "cobranca",
        status: "enviado",
        sent_at: new Date().toISOString()
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Erro desconhecido";
      errors.push(message);

      await supabase.from("whatsapp_logs").insert({
        user_id: payload.user_id,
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
    failed: errors.length,
    errors
  });
});
