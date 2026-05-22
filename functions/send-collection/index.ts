import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const whatsappToken = Deno.env.get("WHATSAPP_TOKEN") ?? "";
const phoneNumberId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID") ?? "";

const supabase = createClient(supabaseUrl, supabaseAnonKey);

type SendRequest = {
  user_id: string;
  client_id: string;
  loan_id: string;
  installment_id?: string;
  message_type?: "cobranca" | "pix" | "atraso";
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

  return response.json();
}

Deno.serve(async (request) => {
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  if (!whatsappToken || !phoneNumberId) {
    return Response.json({ error: "WhatsApp Business API não configurada." }, { status: 400 });
  }

  const payload = (await request.json()) as SendRequest;

  const { data: client, error: clientError } = await supabase
    .from("clients")
    .select("id,user_id,name,phone")
    .eq("id", payload.client_id)
    .eq("user_id", payload.user_id)
    .single();

  if (clientError) {
    return Response.json({ error: clientError.message }, { status: 400 });
  }

  const messageType = payload.message_type ?? "cobranca";
  let message = "";

  if (messageType === "pix") {
    const { data, error } = await supabase.rpc("generate_pix_message", {
      target_user_id: payload.user_id,
      target_client_id: payload.client_id,
      target_loan_id: payload.loan_id,
      target_installment_id: payload.installment_id ?? null
    });

    if (error) {
      return Response.json({ error: error.message }, { status: 400 });
    }

    message = data;
  } else {
    const { data: template } = await supabase
      .from("message_templates")
      .select("content")
      .eq("user_id", payload.user_id)
      .eq("type", messageType)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    const { data: installment } = await supabase
      .from("installments")
      .select("amount")
      .eq("id", payload.installment_id)
      .maybeSingle();

    const { data: pix } = await supabase
      .from("pix_settings")
      .select("pix_key,pix_name,bank_name")
      .eq("user_id", payload.user_id)
      .maybeSingle();

    message = (template?.content ?? "Olá, {{client_name}}. Sua cobrança de R$ {{amount}} está em aberto. PIX: {{pix_key}}.")
      .replaceAll("{{client_name}}", client.name)
      .replaceAll("{{amount}}", String(installment?.amount ?? ""))
      .replaceAll("{{pix_key}}", pix?.pix_key ?? "")
      .replaceAll("{{pix_name}}", pix?.pix_name ?? "")
      .replaceAll("{{bank_name}}", pix?.bank_name ?? "");
  }

  try {
    const result = await sendWhatsApp(onlyDigits(client.phone), message);
    const sentAt = new Date().toISOString();

    const { error: logError } = await supabase.from("whatsapp_logs").insert({
      user_id: payload.user_id,
      client_id: payload.client_id,
      loan_id: payload.loan_id,
      message_type: messageType,
      status: "enviado",
      sent_at: sentAt
    });

    if (logError) {
      throw logError;
    }

    return Response.json({ ok: true, provider: result });
  } catch (error) {
    await supabase.from("whatsapp_logs").insert({
      user_id: payload.user_id,
      client_id: payload.client_id,
      loan_id: payload.loan_id,
      message_type: messageType,
      status: "erro",
      response_text: error instanceof Error ? error.message : "Erro desconhecido"
    });

    return Response.json(
      { error: error instanceof Error ? error.message : "Erro desconhecido" },
      { status: 500 }
    );
  }
});
