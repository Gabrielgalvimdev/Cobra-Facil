import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const whatsappToken = Deno.env.get("WHATSAPP_TOKEN") ?? "";
const phoneNumberId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID") ?? "";
const appId = Deno.env.get("APP_ID") ?? "";
const businessAccountId = Deno.env.get("WHATSAPP_BUSINESS_ACCOUNT_ID") ?? "";

type WhatsAppPayload = {
  user_id?: string;
  to: string;
  body?: string;
  media_url?: string;
  mediaUrl?: string;
  kind?: "text" | "image" | "sticker";
  message_type?: string;
  customerId?: string;
  customer_id?: string;
  clientId?: string;
  client_id?: string;
  loanId?: string;
  loan_id?: string;
  installmentId?: string;
  installment_id?: string;
};

function onlyDigits(value: string) {
  return value.replace(/\D/g, "");
}

function buildMetaPayload(input: WhatsAppPayload) {
  const kind = input.kind ?? "text";
  const mediaUrl = input.media_url ?? input.mediaUrl;

  if (kind === "image") {
    return {
      messaging_product: "whatsapp",
      to: onlyDigits(input.to),
      type: "image",
      image: {
        link: mediaUrl,
        caption: input.body
      }
    };
  }

  if (kind === "sticker") {
    return {
      messaging_product: "whatsapp",
      to: onlyDigits(input.to),
      type: "sticker",
      sticker: {
        link: mediaUrl
      }
    };
  }

  return {
    messaging_product: "whatsapp",
    to: onlyDigits(input.to),
    type: "text",
    text: {
      preview_url: false,
      body: input.body ?? ""
    }
  };
}

async function sendToMeta(input: WhatsAppPayload) {
  const response = await fetch(`https://graph.facebook.com/v20.0/${phoneNumberId}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${whatsappToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(buildMetaPayload(input))
  });

  const json = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(JSON.stringify(json));
  }

  return json;
}

Deno.serve(async (request) => {
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  if (!whatsappToken || !phoneNumberId) {
    return Response.json(
      {
        error: "WhatsApp Cloud API não configurada.",
        app_id: appId,
        whatsapp_business_account_id: businessAccountId,
        phone_number_id: phoneNumberId
      },
      { status: 400 }
    );
  }

  const authorization = request.headers.get("Authorization") ?? "";
  const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    global: {
      headers: {
        Authorization: authorization
      }
    }
  });
  const input = (await request.json()) as WhatsAppPayload;
  const userId = input.user_id;
  const customerId = input.customer_id ?? input.customerId;
  const clientId = input.client_id ?? input.clientId;
  const loanId = input.loan_id ?? input.loanId;
  const installmentId = input.installment_id ?? input.installmentId;
  const messageType = input.message_type ?? "collection";

  try {
    const providerResponse = await sendToMeta(input);
    const providerMessageId = providerResponse?.messages?.[0]?.id;
    const sentAt = new Date().toISOString();

    if (userId && customerId) {
      await supabase.from("message_logs").insert({
        user_id: userId,
        customer_id: customerId,
        installment_id: installmentId ?? null,
        channel: "whatsapp_business",
        provider_message_id: providerMessageId ?? null,
        status: "sent",
        body: input.body ?? input.media_url ?? input.mediaUrl ?? "",
        sent_at: sentAt
      });
    }

    if (installmentId) {
      await supabase.from("installments").update({ status: "sent" }).eq("id", installmentId);
    }

    if (userId && clientId) {
      await supabase.from("whatsapp_logs").insert({
        user_id: userId,
        client_id: clientId,
        loan_id: loanId ?? null,
        installment_id: installmentId ?? null,
        message_id: providerMessageId ?? null,
        from_phone: phoneNumberId,
        to_phone: onlyDigits(input.to),
        message_type: messageType,
        status: "enviado",
        sent_at: sentAt,
        message_text: input.body ?? input.media_url ?? input.mediaUrl ?? "",
        raw_payload: providerResponse
      });
    }

    return Response.json({
      ok: true,
      providerMessageId,
      providerResponse
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Erro desconhecido";

    if (userId && customerId) {
      await supabase.from("message_logs").insert({
        user_id: userId,
        customer_id: customerId,
        installment_id: installmentId ?? null,
        channel: "whatsapp_business",
        status: "error",
        body: message
      });
    }

    if (userId && clientId) {
      await supabase.from("whatsapp_logs").insert({
        user_id: userId,
        client_id: clientId,
        loan_id: loanId ?? null,
        installment_id: installmentId ?? null,
        from_phone: phoneNumberId,
        to_phone: onlyDigits(input.to),
        message_type: messageType,
        status: "erro",
        response_text: message,
        message_text: input.body ?? input.media_url ?? input.mediaUrl ?? "",
        raw_payload: input
      });
    }

    return Response.json({ ok: false, error: message }, { status: 500 });
  }
});
