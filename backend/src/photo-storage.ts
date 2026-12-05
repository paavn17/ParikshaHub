import { createHash } from "node:crypto";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

export function photoContentType(bytes: Buffer) {
  if (bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) {
    return "image/png";
  }
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  return null;
}

export const admitCardKey = (id: string) => `admit-cards/${id}.pdf`;

export function createObjectStorage(bucket: string) {
  const endpoint = process.env.S3_ENDPOINT;
  const client = new S3Client({
    region: process.env.AWS_REGION ?? "us-east-1",
    endpoint,
    forcePathStyle: Boolean(endpoint),
    requestChecksumCalculation: "WHEN_REQUIRED",
    maxAttempts: 2,
  });

  return {
    async write(key: string, bytes: Buffer, type: string) {
      await client.send(new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: bytes,
        ContentType: type,
      }), { abortSignal: AbortSignal.timeout(10000) });
    },

    async read(key: string) {
      const object = await client.send(new GetObjectCommand({
        Bucket: bucket,
        Key: key,
      }), { abortSignal: AbortSignal.timeout(10000) });
      if (!object.Body) throw new Error("Stored object is missing its content");
      return Buffer.from(await object.Body.transformToByteArray());
    },
  };
}

export function createPhotoStorage(bucket: string) {
  const storage = createObjectStorage(bucket);
  return {
    read: storage.read,
    async save(accountId: string, bytes: Buffer, type: string) {
      const digest = createHash("sha256").update(bytes).digest("hex");
      const key = `candidate-photos/${accountId}/${digest}`;
      await storage.write(key, bytes, type);
      return key;
    },
  };
}
