// ===========================================
// Aim Expense — Root tRPC Router
// ===========================================

import { router } from "../trpc";
import { eventRouter } from "./event.router";
import { paymentRouter } from "./payment.router";
import { orgRouter } from "./org.router";
import { branchRouter } from "./branch.router";
import { payeeRouter } from "./payee.router";
import { bankRouter } from "./bank.router";
import { companyBankRouter } from "./company-bank.router";
import { subscriptionRouter } from "./subscription.router";
import { userRouter } from "./user.router";
import { eventAssignmentRouter } from "./event-assignment.router";
import { reportRouter } from "./report.router";
import { customerRouter } from "./customer.router";
import { dbdRouter } from "./dbd.router";
import { quotationRouter } from "./quotation.router";
import { billingRouter } from "./billing.router";
import { taxInvoiceRouter } from "./taxInvoice.router";
import { lineGroupRouter } from "./line-group.router";
import { affiliateRouter } from "./affiliate.router";
import { affiliateAdminRouter } from "./affiliate-admin.router";
import { backofficeRouter } from "./backoffice.router";
import { googleAccessRouter } from "./google-access.router";
import { statementRouter } from "./statement.router";
import { creditNoteRouter } from "./creditNote.router";
import { periodCloseRouter } from "./periodClose.router";
import { purchaseNoteRouter } from "./purchaseNote.router";
import { salesImportRouter } from "./salesImport.router";

export const appRouter = router({
  event: eventRouter,
  payment: paymentRouter,
  org: orgRouter,
  branch: branchRouter,
  payee: payeeRouter,
  bank: bankRouter,
  companyBank: companyBankRouter,
  subscription: subscriptionRouter,
  user: userRouter,
  eventAssignment: eventAssignmentRouter,
  report: reportRouter,
  customer: customerRouter,
  dbd: dbdRouter,
  quotation: quotationRouter,
  billing: billingRouter,
  taxInvoice: taxInvoiceRouter,
  creditNote: creditNoteRouter, // SALE-02
  periodClose: periodCloseRouter, // CTRL-01
  purchaseNote: purchaseNoteRouter, // PUR-11
  salesImport: salesImportRouter, // BULK-IMPORT
  lineGroup: lineGroupRouter,
  affiliate: affiliateRouter,
  affiliateAdmin: affiliateAdminRouter,
  backoffice: backofficeRouter,
  googleAccess: googleAccessRouter,
  statement: statementRouter,
});

export type AppRouter = typeof appRouter;
