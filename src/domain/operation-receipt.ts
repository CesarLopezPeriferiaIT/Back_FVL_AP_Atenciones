export interface OperationReceipt {
  readonly operationId: string;
  readonly visitId: string;
  readonly status: "APPLIED";
  readonly receiptId: string;
  readonly acknowledgedAt: string;
  readonly serverVersion: string;
}

export interface ReceiptEnvelope {
  readonly message: string;
  readonly error: false;
  readonly code: "OK";
  readonly data: OperationReceipt;
}

export function receiptEnvelope(receipt: OperationReceipt): ReceiptEnvelope {
  return {
    message: "Operación confirmada",
    error: false,
    code: "OK",
    data: receipt,
  };
}
