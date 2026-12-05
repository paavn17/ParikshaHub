import PDFDocument from "pdfkit";
import QRCode from "qrcode";

export type AdmitCardDetails = {
  id: string;
  fullName: string;
  centreName: string;
  district: number;
  shift: number;
  seatNumber: number;
};

export async function renderAdmitCard(card: AdmitCardDetails, photo: Buffer, publicAppUrl: string) {
  const verifyUrl = new URL(`/verify-admit-card/${card.id}`, publicAppUrl).href;
  const qr = await QRCode.toBuffer(verifyUrl, { width: 360, errorCorrectionLevel: "M" });
  const pdf = new PDFDocument({ size: "A4", margin: 48, info: { Title: "ParikshaHub Admit Card" } });

  try {
    pdf.font("Helvetica-Bold").fontSize(26).fillColor("#182231").text("ParikshaHub");
    pdf.moveDown(0.2).font("Helvetica").fontSize(16).text("Exam admit card");
    pdf.moveDown(0.7);

    const top = pdf.y;
    pdf.strokeColor("#d8dfe8").moveTo(48, top).lineTo(547, top).stroke();
    const detailsTop = top + 26;
    pdf.image(photo, 415, detailsTop, { fit: [132, 152], align: "center", valign: "center" });
    pdf.y = detailsTop;
    const details = [
      ["Candidate", card.fullName],
      ["District", `District ${String(card.district).padStart(2, "0")}`],
      ["Exam centre", card.centreName],
      ["Shift", String(card.shift)],
      ["Seat number", String(card.seatNumber)],
    ];
    for (const [label, value] of details) {
      pdf.font("Helvetica-Bold").fillColor("#475569").fontSize(10).text(label, 48, pdf.y, { width: 338 });
      pdf.moveDown(0.15).font("Helvetica").fillColor("#182231").fontSize(15).text(value, { width: 338 });
      pdf.moveDown(0.65);
    }

    const qrTop = Math.max(pdf.y + 12, detailsTop + 166);
    pdf.image(qr, 48, qrTop, { width: 108 });
    pdf.font("Helvetica").fontSize(12).fillColor("#204a86")
      .text("Verify this admit card", 170, qrTop + 45, { link: verifyUrl, underline: true });
    pdf.end();

    const chunks: Buffer[] = [];
    for await (const chunk of pdf) chunks.push(chunk);
    return Buffer.concat(chunks);
  } catch (error) {
    pdf.destroy();
    throw error;
  }
}
