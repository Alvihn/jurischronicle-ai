import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyProviderBundle } from './providerClassifier';

test('classifyProviderBundle detects EMS records', () => {
  const result = classifyProviderBundle('Alameda_County_Metro_EMS_Run_Sheet.pdf');
  assert.equal(result.category, 'EMS & Trauma Transport');
  assert.equal(result.confidence >= 0.9, true);
});

test('classifyProviderBundle detects Emergency Department records', () => {
  const result = classifyProviderBundle('St_Jude_Emergency_Dept_Trauma_Chart.pdf');
  assert.equal(result.category, 'Emergency Dept & Hospital Inpatient');
});

test('classifyProviderBundle detects Radiology MRI scans', () => {
  const result = classifyProviderBundle('Precision_Imaging_1.5T_Cervical_MRI_Report.pdf');
  assert.equal(result.category, 'Diagnostic Radiology / Imaging');
});

test('classifyProviderBundle detects Operative Surgical reports', () => {
  const result = classifyProviderBundle('Operative_Report_ACDF_Discectomy_St_Jude.pdf');
  assert.equal(result.category, 'Surgical Specialist & Operative Pavilion');
});

test('classifyProviderBundle detects Physical Therapy rehab notes', () => {
  const result = classifyProviderBundle('Oakland_Physical_Therapy_24_Sessions_Discharge.pdf');
  assert.equal(result.category, 'Physical Therapy & Rehabilitation');
});

test('classifyProviderBundle detects Insurance Subrogation Liens', () => {
  const result = classifyProviderBundle('Blue_Shield_Health_Insurance_Lien_Ledger.pdf');
  assert.equal(result.category, 'Insurance Liens & Subrogation Ledgers');
});
