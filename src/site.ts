import { randomUUID } from "node:crypto";
import { httpsTransport, type Transport } from "./net.ts";
import { DELIVERY_HEADER, EVENT_HEADER, signRequest, type SigningKey } from "./signature.ts";
import type { Event } from "./schemas.ts";

export interface Delivery {
  // Origin of the site
  origin: string;
  key: SigningKey;
  eventsUrl: string;
  event: Event;
  deliveryId?: string;
  transport?: Transport;
  // Lets the delivery reach an `http://localhost` platform, for local development
  allowLocalhost?: boolean;
}

export interface DeliveryOutcome {
  delivered: boolean;
  // Worth trying again later
  retry: boolean;
  status: number | null;
  error: string | null;
}

// One attempt, the queue and its delays stay with the site
export async function deliverEvent(delivery: Delivery): Promise<DeliveryOutcome> {
  const body = JSON.stringify(delivery.event);
  const headers = {
    ...signRequest({ method: "POST", url: delivery.eventsUrl, body }, delivery.key, delivery.origin),
    "content-type": "application/json",
    [EVENT_HEADER]: delivery.event.type,
    [DELIVERY_HEADER]: delivery.deliveryId ?? randomUUID(),
  };
  try {
    const { status } = await (delivery.transport ?? httpsTransport({ allowLocalhost: delivery.allowLocalhost }))(delivery.eventsUrl, {
      method: "POST",
      headers,
      body,
    });
    const delivered = status >= 200 && status < 300;
    // A redirect is never followed, so trying again would change nothing
    const retry = !delivered && (status === 408 || status === 429 || status >= 500);
    return { delivered, retry, status, error: null };
  } catch (error) {
    return { delivered: false, retry: true, status: null, error: error instanceof Error ? error.message : String(error) };
  }
}
