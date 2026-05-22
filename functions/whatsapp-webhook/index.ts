import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const verifyToken =
  Deno.env.get("WHATSAPP_VERIFY_TOKEN") ??
  Deno.env.get("WHATSAPP_WEBHOOK_VERIFY_TOKEN") ??
  "";
const whatsappNumber = onlyDigits(Deno.env.get("WHATSAPP_NUMBER") ?? "5592994678469");

const supabase = createClient(supabaseUrl, serviceRoleKey);

type WhatsAppMessage = {
  id?: string;
  from?: string;
  timestamp?: string;
  type?: string;
  text?: { body?: string };
  button?: { text?: string };
  interactive?: {
    button_reply?: { title?: string };
    list_reply?: { title?: string };
  };
};

type WhatsAppStatus = {
  id?: string;
  status?: string;
  timestamp?: string;
  recipient_id?: string;
  errors?: { title?: string; message?: string; code?: number }[];
};

type ClientRow = {
  id: string;
  user_id: string;
  phone: string;
};

type InstallmentRow = {
  id: string;
  loan_id: string;
};

function onlyDigits(value: string) {
  return value.replace(/\D/g, "");
}

function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}

function fromUnixTimestamp(timestamp?: string) {
  const seconds = Number(timestamp);

  if (!Number.isFinite(seconds)) return new Date().toISOString();
  return new Date(seconds * 1000).toISOString();
}

function extractMessageText(message: WhatsAppMessage) {
  return (
    message.text?.body ??
    message.button?.text ??
    message.interactive?.button_reply?.title ??
    message.interactive?.list_reply?.title ??
    `[${message.type ?? "mensagem"}]`
  );
}

function hasPaymentIntent(text: string) {
  return /\b(paguei|pix|feito|enviei|mandei|transferi|pago)\b/i.test(text);
}

function phonesMatch(clientPhone: string, fromPhone: string) {
  const client = onlyDigits(clientPhone);
  const from = onlyDigits(fromPhone);

  return client === from || client.endsWith(from.slice(-10)) || from.endsWith(client.slice(-10));
}

function getValuePayload(payload: any) {
  return payload.entry?.flatMap((entry: any) => entry.changes?.map((change: any) => change.value) ?? []) ?? [];
}

async function recordWebhookEvent(input: {
  eventId: string;
  eventType: string;
  userId?: string | null;
  clientId?: string | null;
  loanId?: string | null;
  installmentId?: string | null;
  messageId?: string | null;
  fromPhone?: string | null;
  toPhone?: string | null;
  messageText?: string | null;
  status?: string | null;
  errorMessage?: string | null;
  rawPayload: unknown;
}) {
  const { error } = await supabase.from("whatsapp_webhook_events").insert({
    event_id: input.eventId,
    event_type: input.eventType,
    user_id: input.userId ?? null,
    client_id: input.clientId ?? null,
    loan_id: input.loanId ?? null,
    installment_id: input.installmentId ?? null,
    message_id: input.messageId ?? null,
    from_phone: input.fromPhone ?? null,
    to_phone: input.toPhone ?? null,
    message_text: input.messageText ?? null,
    status: input.status ?? null,
    error_message: input.errorMessage ?? null,
    raw_payload: input.rawPayload
  });

  if (error && error.code !== "23505") {
    console.error("webhook event insert failed", error.message);
  }

  return !error;
}

async function findClientByPhone(fromPhone: string): Promise<ClientRow | null> {
  const { data, error } = await supabase.from("clients").select("id,user_id,phone");

  if (error) throw error;

  return ((data ?? []) as ClientRow[]).find((client) => phonesMatch(client.phone, fromPhone)) ?? null;
}

async function findCurrentInstallment(client: ClientRow): Promise<InstallmentRow | null> {
  const today = new Date().toISOString().slice(0, 10);
  const { data, error } = await supabase
    .from("installments")
    .select("id,loan_id")
    .eq("user_id", client.user_id)
    .eq("client_id", client.id)
    .in("status", ["pendente", "enviado", "atraso", "respondido", "aguardando_confirmacao"])
    .lte("due_date", today)
    .order("due_date", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  return data as InstallmentRow | null;
}

async function handleIncomingMessage(message: WhatsAppMessage, value: any) {
  const messageId = message.id ?? `message:${message.from}:${message.timestamp}`;
  const fromPhone = onlyDigits(message.from ?? "");
  const toPhone = onlyDigits(value.metadata?.display_phone_number ?? whatsappNumber);
  const messageText = extractMessageText(message);
  const repliedAt = fromUnixTimestamp(message.timestamp);
  const paymentIntent = hasPaymentIntent(messageText);
  const replyStatus = paymentIntent ? "aguardando_confirmacao" : "respondido";

  const inserted = await recordWebhookEvent({
    eventId: messageId,
    eventType: "message",
    messageId,
    fromPhone,
    toPhone,
    messageText,
    status: replyStatus,
    rawPayload: value
  });

  if (!inserted || !fromPhone) return;

  try {
    const client = await findClientByPhone(fromPhone);

    if (!client) {
      await recordWebhookEvent({
        eventId: `${messageId}:client_not_found`,
        eventType: "error",
        messageId,
        fromPhone,
        toPhone,
        messageText,
        status: "erro",
        errorMessage: "Cliente nao encontrado pelo telefone.",
        rawPayload: value
      });
      return;
    }

    const installment = await findCurrentInstallment(client);
    const loanId = installment?.loan_id ?? null;
    const installmentId = installment?.id ?? null;

    await supabase.from("whatsapp_logs").insert({
      user_id: client.user_id,
      client_id: client.id,
      loan_id: loanId,
      installment_id: installmentId,
      message_id: messageId,
      from_phone: fromPhone,
      to_phone: toPhone,
      message_type: "resposta",
      status: replyStatus,
      replied_at: repliedAt,
      response_text: messageText,
      message_text: messageText,
      raw_payload: value
    });

    await supabase.from("last_customer_replies").upsert(
      {
        user_id: client.user_id,
        client_id: client.id,
        loan_id: loanId,
        installment_id: installmentId,
        from_phone: fromPhone,
        message_id: messageId,
        message_text: messageText,
        reply_status: replyStatus,
        replied_at: repliedAt,
        raw_payload: value
      },
      { onConflict: "client_id" }
    );

    await supabase
      .from("whatsapp_webhook_events")
      .update({
        user_id: client.user_id,
        client_id: client.id,
        loan_id: loanId,
        installment_id: installmentId
      })
      .eq("event_id", messageId);

    if (installmentId) {
      await supabase.from("installments").update({ status: replyStatus }).eq("id", installmentId);
    }

    if (loanId) {
      await supabase.from("loans").update({ status: replyStatus }).eq("id", loanId).neq("status", "pago");
    }
  } catch (error) {
    const messageTextError = error instanceof Error ? error.message : "Erro desconhecido";

    await recordWebhookEvent({
      eventId: `${messageId}:processing_error`,
      eventType: "error",
      messageId,
      fromPhone,
      toPhone,
      messageText,
      status: "erro",
      errorMessage: messageTextError,
      rawPayload: value
    });
  }
}

async function handleMessageStatus(status: WhatsAppStatus, value: any) {
  const messageId = status.id ?? `status:${status.recipient_id}:${status.timestamp}`;
  const eventId = `status:${messageId}:${status.status ?? "unknown"}`;
  const toPhone = onlyDigits(status.recipient_id ?? "");
  const sentAt = fromUnixTimestamp(status.timestamp);
  const mappedStatus =
    status.status === "read" ? "lido" : status.status === "delivered" ? "entregue" : status.status ?? "enviado";
  const errorMessage = status.errors?.map((error) => error.message ?? error.title ?? error.code).join("; ");

  const inserted = await recordWebhookEvent({
    eventId,
    eventType: "status",
    messageId,
    fromPhone: whatsappNumber,
    toPhone,
    status: mappedStatus,
    errorMessage,
    rawPayload: value
  });

  if (!inserted) return;

  const { data: log } = await supabase
    .from("whatsapp_logs")
    .select("id,user_id,client_id,loan_id,installment_id")
    .eq("message_id", messageId)
    .maybeSingle();

  if (log?.id) {
    await supabase
      .from("whatsapp_logs")
      .update({
        status: mappedStatus,
        sent_at: sentAt,
        raw_payload: value,
        response_text: errorMessage ?? null
      })
      .eq("id", log.id);

    await supabase
      .from("whatsapp_webhook_events")
      .update({
        user_id: log.user_id,
        client_id: log.client_id,
        loan_id: log.loan_id,
        installment_id: log.installment_id
      })
      .eq("event_id", eventId);
  }
}

Deno.serve(async (request) => {
  const url = new URL(request.url);

  if (request.method === "GET") {
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");

    if (mode === "subscribe" && token === verifyToken && challenge) {
      return new Response(challenge, { status: 200 });
    }

    return new Response("Verification failed", { status: 403 });
  }

  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  let payload: any;

  try {
    payload = await request.json();
  } catch {
    return json({ received: true });
  }

  EdgeRuntime.waitUntil(
    (async () => {
      const values = getValuePayload(payload);

      for (const value of values) {
        const messages = (value.messages ?? []) as WhatsAppMessage[];
        const statuses = (value.statuses ?? []) as WhatsAppStatus[];

        await Promise.all([
          ...messages.map((message) => handleIncomingMessage(message, value)),
          ...statuses.map((status) => handleMessageStatus(status, value))
        ]);
      }
    })()
  );

  return json({ received: true });
});
