import { createHmac, timingSafeEqual } from "node:crypto";

export const examFeePaise = 50_000;

export type GatewayCharge = {
  reference: string;
  chargeId: string;
  amountPaise: number;
};

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(value);
}

export function readCharge(payload: unknown): GatewayCharge | null {
  if (!payload || typeof payload !== "object") return null;
  const { reference, chargeId, amountPaise } = payload as Partial<GatewayCharge>;
  if (!isUuid(reference) || !isUuid(chargeId) || amountPaise !== examFeePaise) return null;
  return { reference, chargeId, amountPaise };
}

export function signCallback(body: Buffer | string, secret: string) {
  return createHmac("sha256", secret).update(body).digest("hex");
}

export function validCallback(body: Buffer, signature: string | undefined, secret: string) {
  if (!signature || !/^[0-9a-f]{64}$/.test(signature)) return false;
  return timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(signCallback(body, secret), "hex"));
}
