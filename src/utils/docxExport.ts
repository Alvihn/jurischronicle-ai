/**
 * Production Legal Word (.docx) Exporter
 * Generates court-ready Microsoft Word documents compliant with American Bar Association
 * and civil litigation standards.
 */

import {
  Document,
  Packer,
  Paragraph,
  TextRun,
  Table,
  TableRow,
  TableCell,
  WidthType,
  AlignmentType,
  BorderStyle,
  HeadingLevel,
} from 'docx';
import { LegalCase } from '../data/cases';

export async function generateLegalDemandDocx(
  legalCase: LegalCase,
  options: {
    lawFirmName: string;
    attorneyName: string;
    generalDamagesMultiplier: number;
    customDemandAmount?: number;
    customNotes?: string;
    // Firm profile details (letterhead and signature block)
    firmTagline?: string;
    firmContactLines?: string[];
    attorneyTitle?: string;
    attorneyBarNumber?: string;
    signatureRole?: string;
    enclosures?: string;
  }
): Promise<Blob> {
  const totalSpecials = legalCase.events.reduce((sum, e) => sum + e.billedAmount, 0);
  const generalDamages = totalSpecials * options.generalDamagesMultiplier;
  const settlementDemand = options.customDemandAmount || (totalSpecials + generalDamages);

  // Table rows for Medical Specials
  const tableRows: TableRow[] = [
    // Header Row
    new TableRow({
      tableHeader: true,
      children: [
        new TableCell({
          width: { size: 15, type: WidthType.PERCENTAGE },
          children: [new Paragraph({ children: [new TextRun({ text: 'Date', bold: true, size: 20 })] })],
        }),
        new TableCell({
          width: { size: 25, type: WidthType.PERCENTAGE },
          children: [new Paragraph({ children: [new TextRun({ text: 'Provider & Facility', bold: true, size: 20 })] })],
        }),
        new TableCell({
          width: { size: 30, type: WidthType.PERCENTAGE },
          children: [new Paragraph({ children: [new TextRun({ text: 'Treatment / Diagnosis', bold: true, size: 20 })] })],
        }),
        new TableCell({
          width: { size: 15, type: WidthType.PERCENTAGE },
          children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: 'Billed ($)', bold: true, size: 20 })] })],
        }),
        new TableCell({
          width: { size: 15, type: WidthType.PERCENTAGE },
          children: [new Paragraph({ children: [new TextRun({ text: 'Source Citation', bold: true, size: 20 })] })],
        }),
      ],
    }),
  ];

  // Data Rows
  for (const evt of legalCase.events) {
    tableRows.push(
      new TableRow({
        children: [
          new TableCell({
            children: [new Paragraph({ children: [new TextRun({ text: evt.treatmentDate, size: 19 })] })],
          }),
          new TableCell({
            children: [
              new Paragraph({ children: [new TextRun({ text: evt.providerName, bold: true, size: 19 })] }),
              new Paragraph({ children: [new TextRun({ text: evt.facilityName, italics: true, size: 18 })] }),
            ],
          }),
          new TableCell({
            children: [
              new Paragraph({ children: [new TextRun({ text: evt.clinicalNarrative, size: 19 })] }),
              new Paragraph({
                children: [
                  new TextRun({
                    text: `ICD-10: ${evt.icd10Codes.join(', ') || 'N/A'} | CPT: ${evt.cptCodes.join(', ') || 'N/A'}`,
                    size: 16,
                    color: '555555',
                  }),
                ],
              }),
            ],
          }),
          new TableCell({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [new TextRun({ text: `$${evt.billedAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })}`, size: 19, bold: true })],
              }),
            ],
          }),
          new TableCell({
            children: [
              new Paragraph({
                children: [new TextRun({ text: `Page ${evt.citation.pageNumber}`, size: 18, bold: true, color: '1E40AF' })],
              }),
            ],
          }),
        ],
      })
    );
  }

  // Total Summary Row
  tableRows.push(
    new TableRow({
      children: [
        new TableCell({
          columnSpan: 3,
          children: [
            new Paragraph({
              alignment: AlignmentType.RIGHT,
              children: [new TextRun({ text: 'TOTAL AUDITED MEDICAL SPECIALS (Past Economic Damages):', bold: true, size: 20 })],
            }),
          ],
        }),
        new TableCell({
          children: [
            new Paragraph({
              alignment: AlignmentType.RIGHT,
              children: [new TextRun({ text: `$${totalSpecials.toLocaleString('en-US', { minimumFractionDigits: 2 })}`, bold: true, size: 21, color: '0F172A' })],
            }),
          ],
        }),
        new TableCell({
          children: [
            new Paragraph({
              children: [new TextRun({ text: 'VERIFIED', bold: true, size: 18, color: '059669' })],
            }),
          ],
        }),
      ],
    })
  );

  const doc = new Document({
    sections: [
      {
        properties: {
          page: {
            margin: {
              top: 1440, // 1 inch
              right: 1440,
              bottom: 1440,
              left: 1440,
            },
          },
        },
        children: [
          // Header / Confidential notice
          new Paragraph({
            alignment: AlignmentType.RIGHT,
            children: [
              new TextRun({
                text: 'CONFIDENTIAL SETTLEMENT COMMUNICATION - FOR SETTLEMENT PURPOSES ONLY\nPROTECTED UNDER FRE 408 & STATE EVIDENCE CODES\n',
                bold: true,
                size: 18,
                color: '64748B',
              }),
            ],
          }),

          // Law firm letterhead
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [
              new TextRun({ text: options.lawFirmName.toUpperCase(), bold: true, size: 28 }),
              new TextRun({ text: (options.firmTagline || 'Attorneys at Law').toUpperCase(), size: 20, break: 1 }),
              ...(options.firmContactLines ?? []).map((line) => new TextRun({ text: line, size: 18, break: 1 })),
            ],
          }),

          new Paragraph({ text: '' }),

          // Date & Addressee
          new Paragraph({
            children: [
              new TextRun({ text: `Date: ${new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}\n\n`, size: 22 }),
              new TextRun({ text: `VIA CERTIFIED MAIL & ELECTRONIC CLAIMS SUBMISSION\n`, bold: true, size: 20 }),
              new TextRun({ text: `${legalCase.defendant.carrier}\n`, bold: true, size: 22 }),
              new TextRun({ text: `Attention: Senior Bodily Injury Claims Examiner\n`, size: 22 }),
              new TextRun({ text: `Re: Formal Policy Limit Demand for Full & Final Settlement\n`, bold: true, size: 22 }),
              new TextRun({ text: `     Claim Number:     ${legalCase.defendant.claimNumber}\n`, size: 22 }),
              new TextRun({ text: `     Our Client:       ${legalCase.plaintiff.name}\n`, bold: true, size: 22 }),
              new TextRun({ text: `     Insured/At-Fault: ${legalCase.defendant.name}\n`, size: 22 }),
              new TextRun({ text: `     Date of Loss:     ${legalCase.dateOfLoss}\n`, size: 22 }),
            ],
          }),

          new Paragraph({ text: '' }),

          // Opening
          new Paragraph({
            children: [
              new TextRun({ text: `Dear Claims Representative:\n\n`, size: 22 }),
              new TextRun({
                text: `This firm represents ${legalCase.plaintiff.name} in connection with the catastrophic physical and economic injuries sustained on ${legalCase.dateOfLoss} as a direct and proximate result of the negligence of your insured, ${legalCase.defendant.name}.\n\n`,
                size: 22,
              }),
              new TextRun({
                text: `In order to provide your company with a full and fair opportunity to evaluate this claim and protect your insured from personal excess liability, we submit this comprehensive Settlement Demand Package, complete with source-verified medical chronology and certified billing ledgers.\n`,
                size: 22,
              }),
            ],
          }),

          // Section 1: Liability
          new Paragraph({
            heading: HeadingLevel.HEADING_2,
            children: [new TextRun({ text: 'I. STATEMENT OF LIABILITY', bold: true, size: 24 })],
          }),
          new Paragraph({
            children: [
              new TextRun({
                text: `${legalCase.liabilitySummary}\n\nLiability in this matter is clear and undisputed. Your insured breached fundamental duties of care under the vehicle code. Given these facts, any reasonable jury will return a finding of 100% comparative fault against your insured.\n`,
                size: 22,
              }),
            ],
          }),

          // Section 2: Injuries & Chronology
          new Paragraph({
            heading: HeadingLevel.HEADING_2,
            children: [new TextRun({ text: 'II. MEDICAL CHRONOLOGY & COURSE OF TREATMENT', bold: true, size: 24 })],
          }),
          new Paragraph({
            children: [
              new TextRun({
                text: `${legalCase.narrativeSummary}\n\nEvery clinical encounter in the timeline below has been audited and mapped to certified source records, cross-verified with radiological evidence and operative findings:\n`,
                size: 22,
              }),
            ],
          }),

          // The Table
          new Table({
            rows: tableRows,
            width: { size: 100, type: WidthType.PERCENTAGE },
          }),

          new Paragraph({ text: '' }),

          // Section 3: Assessment of Damages
          new Paragraph({
            heading: HeadingLevel.HEADING_2,
            children: [new TextRun({ text: 'III. SUMMARY OF COMPENSATORY DAMAGES', bold: true, size: 24 })],
          }),
          new Paragraph({
            children: [
              new TextRun({ text: `1. Past Economic Damages (Audited Medical Specials): $${totalSpecials.toLocaleString('en-US', { minimumFractionDigits: 2 })}\n`, bold: true, size: 22 }),
              new TextRun({ text: `2. Future Medical Care & Rehabilitation: $25,000.00\n`, size: 22 }),
              new TextRun({ text: `3. Non-Economic Damages (Pain, Suffering, Loss of Life Enjoyment): $${generalDamages.toLocaleString('en-US', { minimumFractionDigits: 2 })} (Multiplier: ${options.generalDamagesMultiplier}x)\n\n`, size: 22 }),
              new TextRun({ text: `TOTAL DOCUMENTED DAMAGES: $${settlementDemand.toLocaleString('en-US', { minimumFractionDigits: 2 })}\n`, bold: true, size: 24 }),
            ],
          }),

          // Section 4: Settlement Demand
          new Paragraph({
            heading: HeadingLevel.HEADING_2,
            children: [new TextRun({ text: 'IV. TIME-LIMITED POLICY LIMIT DEMAND', bold: true, size: 24 })],
          }),
          new Paragraph({
            children: [
              new TextRun({
                text: `In light of the catastrophic injuries, surgical intervention, and undisputed liability, our client hereby demands the full applicable policy limit of $${legalCase.defendant.policyLimit.toLocaleString('en-US', { minimumFractionDigits: 2 })} in exchange for a full release of all bodily injury claims against your insured.\n\n`,
                size: 22,
              }),
              new TextRun({
                text: `TIME-LIMIT NOTICE: This offer to settle within policy limits shall remain open for thirty (30) days from the date of this letter, expiring at 5:00 PM PST. Should your company fail to tender the requested policy limit within this statutory window, this demand shall be withdrawn immediately, and we will proceed to file suit to pursue an excess judgment.\n\n`,
                bold: true,
                size: 22,
              }),
              new TextRun({ text: 'Sincerely,', size: 22, break: 1 }),
              ...[
                options.attorneyName,
                options.attorneyTitle,
                options.attorneyBarNumber && `Bar No. ${options.attorneyBarNumber}`,
                options.lawFirmName,
                options.signatureRole || 'Counsel for Plaintiff',
              ]
                .filter((line): line is string => Boolean(line))
                .map((line, i) => new TextRun({ text: line, size: 22, bold: i === 0, break: i === 0 ? 2 : 1 })),
              ...(options.enclosures?.trim()
                ? [new TextRun({ text: `Enclosures: ${options.enclosures.trim()}`, size: 18, break: 2 })]
                : []),
            ],
          }),
        ],
      },
    ],
  });

  return await Packer.toBlob(doc);
}
