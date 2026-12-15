import type { AuditRepository } from "../audit/service"
import { writeAuditEvent } from "../audit/service"
import type {
  AdjustInput,
  AdjustResult,
  CancelOrderResult,
  GroupWallet,
  InvoiceCreateInput,
  InvoiceFile,
  InvoiceFilter,
  InvoiceIssueInput,
  InvoiceQuota,
  LedgerEntry,
  LedgerFilter,
  MallInvoice,
  MallOrder,
  MallProduct,
  OrderFilter,
  Page,
  ProductCreateInput,
  ProductFilter,
  ProductKind,
  ProductUpdateInput,
  PurchaseInput,
  PurchaseResult,
  RechargeInput,
  RechargeResult,
  RefundOrderInput,
  ShipmentItem,
  ShipOrderInput,
  ShipOrderResult,
  TransferableFilter,
  TransferableResource,
  TransferInput,
  TransferRecord,
  TransferRecordFilter,
  TransferResult,
  WalletFilter,
} from "./model"
import type { MallRepository } from "./repository"

export type MallService = {
  createInvoice(actorId: string, groupId: string, input: InvoiceCreateInput): Promise<MallInvoice>
  invoiceFile(invoiceId: string, groupId?: string): Promise<InvoiceFile>
  invoiceQuota(groupId: string): Promise<InvoiceQuota>
  issueInvoice(actorId: string, invoiceId: string, input: InvoiceIssueInput): Promise<MallInvoice>
  listInvoices(filter: InvoiceFilter): Promise<Page<MallInvoice>>
  refundOrder(
    actorId: string,
    orderId: string,
    input: RefundOrderInput,
  ): Promise<CancelOrderResult & { readonly reclaimed: number }>
  rejectInvoice(actorId: string, invoiceId: string, reason: string): Promise<MallInvoice>
  listShipment(groupId: string, orderId: string): Promise<readonly ShipmentItem[]>
  listTransferable(
    kind: ProductKind,
    filter: TransferableFilter,
  ): Promise<Page<TransferableResource>>
  listTransfers(filter: TransferRecordFilter): Promise<Page<TransferRecord>>
  shipOrder(actorId: string, orderId: string, input: ShipOrderInput): Promise<ShipOrderResult>
  transfer(actorId: string, input: TransferInput): Promise<TransferResult>
  adjust(actorId: string, input: AdjustInput): Promise<AdjustResult>
  cancelOrder(actorId: string, orderId: string, reason: string): Promise<CancelOrderResult>
  createProduct(actorId: string, input: ProductCreateInput): Promise<MallProduct>
  listAllWallets(filter: WalletFilter): Promise<Page<GroupWallet>>
  listLedger(filter: LedgerFilter): Promise<Page<LedgerEntry>>
  listOrders(filter: OrderFilter): Promise<Page<MallOrder>>
  listProducts(filter: ProductFilter): Promise<Page<MallProduct>>
  listWallets(groupIds: readonly string[]): Promise<readonly GroupWallet[]>
  purchase(actorId: string, groupId: string, input: PurchaseInput): Promise<PurchaseResult>
  recharge(actorId: string, input: RechargeInput): Promise<RechargeResult>
  updateProduct(actorId: string, productId: string, input: ProductUpdateInput): Promise<MallProduct>
}

export const createMallService = (dependencies: {
  readonly auditRepository: AuditRepository
  readonly repository: MallRepository
}): MallService => ({
  createInvoice: async (actorId, groupId, input) => {
    const { invoice, replayed } = await dependencies.repository.createInvoice(
      actorId,
      groupId,
      input,
    )
    if (!replayed) {
      await writeAuditEvent(dependencies.auditRepository, {
        action: "mall.invoice.create",
        actorId,
        metadata: { amountCents: String(invoice.amountCents), groupId },
        outcome: "allowed",
        target: `invoice:${invoice.id}`,
      })
    }
    return invoice
  },
  invoiceFile: (invoiceId, groupId) => dependencies.repository.invoiceFile(invoiceId, groupId),
  invoiceQuota: (groupId) => dependencies.repository.invoiceQuota(groupId),
  issueInvoice: async (actorId, invoiceId, input) => {
    const { invoice, replayed } = await dependencies.repository.issueInvoice(
      actorId,
      invoiceId,
      input,
    )
    if (!replayed) {
      await writeAuditEvent(dependencies.auditRepository, {
        action: "mall.invoice.issue",
        actorId,
        metadata: { groupId: invoice.groupId, invoiceNumber: invoice.invoiceNumber },
        outcome: "allowed",
        target: `invoice:${invoiceId}`,
      })
    }
    return invoice
  },
  listInvoices: (filter) => dependencies.repository.listInvoices(filter),
  refundOrder: async (actorId, orderId, input) => {
    const result = await dependencies.repository.refundOrder(actorId, orderId, input)
    if (!result.replayed) {
      await writeAuditEvent(dependencies.auditRepository, {
        action: "mall.order.refund",
        actorId,
        metadata: {
          groupId: result.groupId,
          orderNo: result.orderNo,
          points: String(result.points),
          reclaimed: String(result.reclaimed),
        },
        outcome: "allowed",
        target: `order:${orderId}`,
      })
    }
    return result
  },
  rejectInvoice: async (actorId, invoiceId, reason) => {
    const { invoice, replayed } = await dependencies.repository.rejectInvoice(
      actorId,
      invoiceId,
      reason,
    )
    if (!replayed) {
      await writeAuditEvent(dependencies.auditRepository, {
        action: "mall.invoice.reject",
        actorId,
        metadata: { groupId: invoice.groupId },
        outcome: "allowed",
        target: `invoice:${invoiceId}`,
      })
    }
    return invoice
  },
  adjust: async (actorId, input) => {
    const result = await dependencies.repository.adjust(actorId, input)
    if (!result.replayed) {
      await writeAuditEvent(dependencies.auditRepository, {
        action: "mall.adjust",
        actorId,
        metadata: { delta: String(result.delta), groupId: input.groupId },
        outcome: "allowed",
        target: `group:${input.groupId}`,
      })
    }
    return result
  },
  cancelOrder: async (actorId, orderId, reason) => {
    const result = await dependencies.repository.cancelOrder(actorId, orderId, reason)
    if (!result.replayed) {
      await writeAuditEvent(dependencies.auditRepository, {
        action: "mall.order.cancel",
        actorId,
        metadata: {
          groupId: result.groupId,
          orderNo: result.orderNo,
          points: String(result.points),
        },
        outcome: "allowed",
        target: `order:${orderId}`,
      })
    }
    return result
  },
  createProduct: async (actorId, input) => {
    const product = await dependencies.repository.createProduct(actorId, input)
    await writeAuditEvent(dependencies.auditRepository, {
      action: "mall.product.create",
      actorId,
      metadata: { pricePoints: String(product.pricePoints), stock: String(product.stock) },
      outcome: "allowed",
      target: `product:${product.id}`,
    })
    return product
  },
  listAllWallets: (filter) => dependencies.repository.listAllWallets(filter),
  listShipment: (groupId, orderId) => dependencies.repository.listShipment(groupId, orderId),
  listTransferable: (kind, filter) => dependencies.repository.listTransferable(kind, filter),
  listTransfers: (filter) => dependencies.repository.listTransfers(filter),
  listLedger: (filter) => dependencies.repository.listLedger(filter),
  listOrders: (filter) => dependencies.repository.listOrders(filter),
  listProducts: (filter) => dependencies.repository.listProducts(filter),
  listWallets: (groupIds) => dependencies.repository.listWallets(groupIds),
  purchase: async (actorId, groupId, input) => {
    const result = await dependencies.repository.purchase(actorId, groupId, input)
    if (!result.replayed) {
      await writeAuditEvent(dependencies.auditRepository, {
        action: "mall.purchase",
        actorId,
        metadata: {
          groupId,
          orderNo: result.orderNo,
          points: String(result.points),
          quantity: String(input.quantity),
        },
        outcome: "allowed",
        target: `product:${input.productId}`,
      })
    }
    return result
  },
  shipOrder: async (actorId, orderId, input) => {
    const result = await dependencies.repository.shipOrder(actorId, orderId, input)
    if (!result.replayed) {
      await writeAuditEvent(dependencies.auditRepository, {
        action: "mall.order.ship",
        actorId,
        metadata: {
          count: String(result.moved),
          groupId: result.groupId,
          orderNo: result.orderNo,
          sourceGroupId: input.sourceGroupId,
        },
        outcome: "allowed",
        target: `order:${orderId}`,
      })
    }
    return result
  },
  transfer: async (actorId, input) => {
    const result = await dependencies.repository.transfer(actorId, input)
    if (!result.replayed) {
      await writeAuditEvent(dependencies.auditRepository, {
        action: "mall.resource.transfer",
        actorId,
        metadata: {
          count: String(result.moved),
          groupId: input.targetGroupId,
          kind: input.kind,
          sourceGroupId: input.sourceGroupId,
        },
        outcome: "allowed",
        target: `group:${input.targetGroupId}`,
      })
    }
    return result
  },
  recharge: async (actorId, input) => {
    const result = await dependencies.repository.recharge(actorId, input)
    if (!result.replayed) {
      await writeAuditEvent(dependencies.auditRepository, {
        action: "mall.recharge",
        actorId,
        metadata: {
          groupId: input.groupId,
          orderNo: result.orderNo,
          points: String(result.points),
        },
        outcome: "allowed",
        target: `group:${input.groupId}`,
      })
    }
    return result
  },
  updateProduct: async (actorId, productId, input) => {
    const product = await dependencies.repository.updateProduct(productId, input)
    await writeAuditEvent(dependencies.auditRepository, {
      action: "mall.product.update",
      actorId,
      metadata: {
        enabled: String(product.enabled),
        pricePoints: String(product.pricePoints),
        stock: String(product.stock),
      },
      outcome: "allowed",
      target: `product:${productId}`,
    })
    return product
  },
})
