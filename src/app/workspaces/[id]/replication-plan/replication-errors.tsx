"use client"

import * as React from "react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Alert, AlertTitle } from "@/components/ui/alert"
import { Pagination, PaginationContent, PaginationItem, PaginationNext, PaginationPrevious } from "@/components/ui/pagination"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import {
  CheckCircleIcon, ChevronRightIcon, CloseIcon, DangerFillIcon, DangerIcon, TableIcon, WarningIcon,
} from "@/components/icons"
// ─── API shape (ListReplicationStateErrors, "[UCDR] Logging API design") ──────

/** The doc leaves asset_type as a free string; "table_data" is the only value in its examples. */
type AssetType = "table_data"

interface ErrorParameter {
  key: string
  value: string
}

export interface ReplicationStateError {
  errorClass: string
  parameters: ErrorParameter[]
  /** Template with `<key>` placeholders filled from `parameters`. */
  message: string
  affectedAssetCounts: { assetType: AssetType; failingCount: number }[]
  /** Capped by DR Manager, so it can hold fewer assets than the counts sum to. */
  affectedAssetsSubset: { fullName: string; assetType: AssetType }[]
}

const ASSET_LABEL: Record<string, string> = {
  table_data: "table",
}

const ASSET_ICON: Record<string, React.ComponentType<{ className?: string; "aria-label"?: string }>> = {
  table_data: TableIcon,
}

/** asset_type is a free string in the API, so unknown types fall back to the table icon and the raw type. */
function assetDisplay(assetType: string) {
  return { Icon: ASSET_ICON[assetType] ?? TableIcon, label: ASSET_LABEL[assetType] ?? assetType }
}

function plural(count: number, [one, many]: [string, string]) {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`
}

const tables = (prefix: string, names: string[]) =>
  names.map((n) => ({ fullName: `${prefix}.${n}`, assetType: "table_data" as const }))

/** Builds `count` distinct table names across schemas, for samples near the subset cap. */
function manyTables(catalog: string, schemas: string[], bases: string[], count: number) {
  return Array.from({ length: count }, (_, i) => {
    const schema = schemas[i % schemas.length]
    const base = bases[Math.floor(i / schemas.length) % bases.length]
    const version = Math.floor(i / (schemas.length * bases.length))
    return { fullName: `${catalog}.${schema}.${base}${version ? `_v${version + 1}` : ""}`, assetType: "table_data" as const }
  })
}

const params = (entries: Record<string, string>): ErrorParameter[] =>
  Object.entries(entries).map(([key, value]) => ({ key, value }))

const s3Report = (path: string) =>
  `${path}/_delta_log: getFileStatus on ${path}/_delta_log: shaded.databricks.awssdk.com.amazonaws.services.s3.model.AmazonS3Exception: Access to storage destination is denied because of serverless network policy; request: HEAD http://primary-bucket.s3.amazonaws.com ${path.replace(/^s3:\/\/[^/]+\//, "")}/_delta_log {} Hadoop 3.5.0, aws-sdk-java/1.12.681 (Service: Amazon S3; Status Code: 403; Error Code: 403 Forbidden; Request ID: null; S3 Extended Request ID: null; Proxy: 192.168.200.20), S3 Extended Request ID: null:403 Forbidden`

const unauthorizedAccess = (path: string, counts: number, subset: ReplicationStateError["affectedAssetsSubset"]): ReplicationStateError => ({
  errorClass: "UNAUTHORIZED_ACCESS",
  parameters: params({ report: s3Report(path) }),
  message: "Unauthorized access:\n<report>",
  affectedAssetCounts: [{ assetType: "table_data", failingCount: counts }],
  affectedAssetsSubset: subset,
})

const systemGroupPermission = (entity: string, groupName: string, count: number, subset: ReplicationStateError["affectedAssetsSubset"]): ReplicationStateError => ({
  errorClass: "DR_INVALID_CONFIGURATION.SYSTEM_WORKSPACE_GROUP_PERMISSION",
  parameters: params({ entity, groupName }),
  message: "Replication of '<entity>' is blocked by workspace-local group '<groupName>'.",
  affectedAssetCounts: [{ assetType: "table_data", failingCount: count }],
  affectedAssetsSubset: subset,
})

const missingDependency = (dependency: string, entity: string): ReplicationStateError => ({
  errorClass: "DR_MISSING_DEPENDENCY.RESOURCE",
  parameters: params({ dependency, entity }),
  message: "A required dependency does not exist on the replica. The missing dependency '<dependency>' is referenced by '<entity>'.",
  affectedAssetCounts: [{ assetType: "table_data", failingCount: 1 }],
  affectedAssetsSubset: [{ fullName: entity, assetType: "table_data" }],
})

// Error classes, messages, parameter keys, and asset types come from the examples in "[UCDR][Logging API] UI mockups".
// Parameter values and asset names are made up to fit this failover group.
const PLAN_1_ERRORS: ReplicationStateError[] = [
  unauthorizedAccess(
    "s3://primary-bucket/external/__unitystorage/catalogs/c8f96a5b-90be-4f26-a750-a7d4ce33d67f/tables/0dd72813-0af8-47c8-855a-27921224bba4",
    316,
    manyTables("ml_catalog", ["features", "training", "scoring"], ["customer_ltv", "churn_signals", "basket_embeddings", "store_traffic", "price_elasticity", "promo_lift", "session_events", "demand_forecast", "raw_events"], 100),
  ),
  unauthorizedAccess(
    "s3://primary-bucket/external/__unitystorage/catalogs/34184e41-e711-4663-8011-a10bfc869b12/tables/189f9c76-4d44-4378-bbb1-274d68043883",
    1,
    tables("analytics.finance", ["budget"]),
  ),
  systemGroupPermission("analytics", "_workspace_admins_ws_prod_east_4168064505363787", 48, tables("analytics.finance", ["gl_entries", "ap_invoices", "ar_aging", "forecast", "fx_rates"])),
  systemGroupPermission("main.sales", "_workspace_users_ws_prod_east_4168064505363787", 12, tables("main.sales", ["orders", "returns", "customers", "regions"])),
  missingDependency("main.default.redact_email", "main.sales.customers"),
  missingDependency("ml_catalog.features.customer_ltv", "ml_catalog.scoring.ltv_predictions"),
]

const PLAN_5_ERRORS: ReplicationStateError[] = [
  unauthorizedAccess(
    "s3://finance-prod/reporting/__unitystorage/catalogs/5a1d2e7c-3f40-4b8e-9c21-7e6f0d4b2a19/tables/9e3b7c10-2d4f-4a6e-8b5c-1f0a9d8e7c6b",
    26,
    tables("finance.reporting", ["daily_close", "monthly_close", "fx_rates", "cost_centers", "headcount"]),
  ),
  missingDependency("finance.default.redact_ssn", "finance.payroll.employees"),
]

const ERRORS_BY_PLAN: Record<string, ReplicationStateError[]> = {
  "plan-1": PLAN_1_ERRORS,
  "plan-5": PLAN_5_ERRORS,
}

export function getReplicationErrors(planId: string): ReplicationStateError[] {
  return ERRORS_BY_PLAN[planId] ?? []
}

/** Indices of errors that affect a catalog, or reference a storage location in a parameter. */
export function errorsForAsset(errors: ReplicationStateError[], asset: { catalog?: string; location?: string }) {
  return errors.flatMap((error, i) => {
    const matches = asset.catalog
      ? error.affectedAssetsSubset.some((a) => a.fullName === asset.catalog || a.fullName.startsWith(`${asset.catalog}.`))
      : error.parameters.some((p) => asset.location && p.value.includes(asset.location))
    return matches ? [i] : []
  })
}

export function affectedTotal(error: ReplicationStateError) {
  return error.affectedAssetCounts.reduce((sum, c) => sum + c.failingCount, 0)
}

/** Stands in for the response's total_errors and total_affected_assets. The mocks have no grouped errors, so they match the rows. */
export function summarizeErrors(errors: ReplicationStateError[]) {
  return {
    totalErrors: errors.length,
    totalAffectedAssets: errors.reduce((sum, e) => sum + affectedTotal(e), 0),
  }
}

export function summaryText(errors: ReplicationStateError[]) {
  const { totalErrors, totalAffectedAssets } = summarizeErrors(errors)
  return `${plural(totalErrors, ["error", "errors"])} affecting ${plural(totalAffectedAssets, ["asset", "assets"])}`
}

const ACRONYMS = new Set(["DR"])

/** `DR_INVALID_CONFIGURATION.MISSING_LOCATION_MAPPING` → "DR invalid configuration: missing location mapping" */
export function readableErrorClass(errorClass: string) {
  const text = errorClass
    .split(".")
    .map((part) => part.split("_").map((w) => (ACRONYMS.has(w) ? w : w.toLowerCase())).join(" "))
    .join(": ")
  return text.charAt(0).toUpperCase() + text.slice(1)
}

// ─── Failover group list tag ───────────────────────────────────────────────────

const LIST_TAG_CLASS = "h-5 gap-1 px-1.5 py-0 text-sm font-normal [&>svg]:size-3.5"

const WARNING_TAG_CLASS = "bg-[var(--background-warning)] text-[var(--warning)]"

const STATUS_TAG_CLASS: Record<"Active" | "Failed" | "Initial Replication", string> = {
  Active: "bg-[var(--background-success)] text-[var(--success)]",
  Failed: "bg-[var(--background-danger)] text-destructive",
  "Initial Replication": "bg-primary/10 text-primary",
}

export function StatusTags({
  status,
  progress,
  errors,
}: {
  status: keyof typeof STATUS_TAG_CLASS
  progress?: number
  errors: ReplicationStateError[]
}) {
  const hasErrors = errors.length > 0
  const label = status === "Initial Replication" ? "Initial replication" : status
  // Errors don't stop the group, so they use warning rather than the red reserved for Failed.
  const colorClass = hasErrors && status !== "Failed" ? WARNING_TAG_CLASS : STATUS_TAG_CLASS[status]

  const tag = (
    <Badge
      className={`${LIST_TAG_CLASS} ${colorClass} relative overflow-hidden`}
      aria-label={hasErrors ? `${label}, ${plural(errors.length, ["error", "errors"])}` : undefined}
    >
      {status === "Initial Replication" && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 animate-[progress-shimmer_1.5s_ease-in-out_infinite] bg-gradient-to-r from-transparent via-current/20 to-transparent motion-reduce:animate-none"
        />
      )}
      {label}
      {progress !== undefined && ` (${progress}%)`}
      {hasErrors && (
        <>
          {" ·"}
          <WarningIcon />
          {errors.length}
        </>
      )}
    </Badge>
  )
  if (!hasErrors) return tag
  return (
    <Tooltip>
      <TooltipTrigger asChild>{tag}</TooltipTrigger>
      <TooltipContent className="first-letter:uppercase">{summaryText(errors)}</TooltipContent>
    </Tooltip>
  )
}

// ─── Replication status card ───────────────────────────────────────────────────

export function ReplicationErrorsAlert({ errors, onView }: { errors: ReplicationStateError[]; onView: () => void }) {
  if (errors.length === 0) return null
  return (
    <Alert variant="destructive" className="flex items-center gap-2 px-3 py-2 [&>svg]:translate-y-0">
      <DangerFillIcon className="size-4 shrink-0" />
      <AlertTitle className="min-w-0 flex-1 truncate font-normal leading-5 text-foreground">
        <span className="font-semibold">{plural(errors.length, ["error", "errors"])}</span>
        {" "}affecting {plural(summarizeErrors(errors).totalAffectedAssets, ["asset", "assets"])} in the secondary workspace
      </AlertTitle>
      <Button variant="outline" size="xs" className="shrink-0 bg-background text-sm text-foreground" onClick={onView}>
        View errors
      </Button>
    </Alert>
  )
}

/** Same tag as the error count in the failover groups list, centered on a failing row's arrow. */
export function FlowErrorTag({ errors, onView }: { errors: ReplicationStateError[]; onView: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge
          asChild
          className={`${LIST_TAG_CLASS} absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 cursor-pointer text-destructive ring-2 ring-background`}
          // The danger tint is translucent in dark mode; layer it over the page background so the arrow doesn't show through.
          style={{ background: "linear-gradient(var(--background-danger), var(--background-danger)), var(--background)" }}
        >
          <button type="button" aria-label={`View ${summaryText(errors)}`} onClick={onView}>
            <DangerIcon />
            {errors.length}
          </button>
        </Badge>
      </TooltipTrigger>
      <TooltipContent side="top" className="first-letter:uppercase">{summaryText(errors)}</TooltipContent>
    </Tooltip>
  )
}

// ─── Errors panel ──────────────────────────────────────────────────────────────

function ParameterValue({ value }: { value: string }) {
  const [expanded, setExpanded] = React.useState(false)
  if (value.length <= 120) return <code className="break-all font-mono text-[12px]">{value}</code>
  return (
    <span className="flex flex-col items-start gap-0.5">
      <code className={`break-all font-mono text-[12px] leading-5 ${expanded ? "" : "line-clamp-2"}`}>{value}</code>
      <Button
        variant="link"
        size="xs"
        className="h-auto p-0 text-sm"
        onClick={(e) => {
          e.stopPropagation()
          setExpanded((v) => !v)
        }}
      >
        {expanded ? "Show less" : "Show more"}
      </Button>
    </span>
  )
}

function ErrorMessage({ error }: { error: ReplicationStateError }) {
  const readableClass = readableErrorClass(error.errorClass)
  const repeatedPrefix = new RegExp(`^${readableClass.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:?\\s*`, "i")
  const message = error.message.replace(repeatedPrefix, "")
  const parts = message.split(/(<\w+>)/)
  return (
    <span className="whitespace-pre-line">
      {parts.map((part, i) => {
        const key = part.match(/^<(\w+)>$/)?.[1]
        const value = key ? error.parameters.find((p) => p.key === key)?.value : undefined
        return value !== undefined ? <ParameterValue key={i} value={value} /> : <React.Fragment key={i}>{part}</React.Fragment>
      })}
    </span>
  )
}

const ASSET_PAGE_SIZE = 10

function ErrorTableRows({ error }: { error: ReplicationStateError }) {
  const [open, setOpen] = React.useState(false)
  const [assetPage, setAssetPage] = React.useState(0)
  const assets = error.affectedAssetsSubset
  const total = affectedTotal(error)
  const assetStart = assetPage * ASSET_PAGE_SIZE
  const visibleAssets = assets.slice(assetStart, assetStart + ASSET_PAGE_SIZE)
  const assetEnd = assetStart + visibleAssets.length

  React.useEffect(() => {
    if (!open) setAssetPage(0)
  }, [open])

  return (
    <>
      <TableRow className="cursor-pointer" onClick={() => setOpen((v) => !v)}>
        <TableCell colSpan={2} className="whitespace-normal align-top">
          <span className="flex items-start gap-2">
            <button
              type="button"
              className="mt-0.5 rounded text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={open ? "Hide affected assets" : "Show affected assets"}
              aria-expanded={open}
              onClick={(e) => {
                e.stopPropagation()
                setOpen((v) => !v)
              }}
            >
              <ChevronRightIcon className={`size-4 transition-transform ${open ? "rotate-90" : ""}`} />
            </button>
            <span className="min-w-0 flex-1 text-sm leading-5 text-foreground">
              <ErrorMessage error={error} />
            </span>
          </span>
        </TableCell>
        <TableCell className="w-36 align-top text-right text-muted-foreground tabular-nums">
          {plural(total, ["asset", "assets"])}
        </TableCell>
      </TableRow>
      {open && visibleAssets.map((asset) => {
        const { Icon, label: assetLabel } = assetDisplay(asset.assetType)
        return (
          <TableRow key={asset.fullName} className="bg-secondary/40 hover:bg-secondary/40 dark:hover:bg-secondary/40">
            <TableCell colSpan={3} className="whitespace-normal pl-10">
              <span className="flex min-w-0 items-center gap-2 text-sm">
                <Icon className="size-4 shrink-0 text-muted-foreground" aria-label={assetLabel} />
                <span className="min-w-0 break-all">{asset.fullName}</span>
              </span>
            </TableCell>
          </TableRow>
        )
      })}
      {open && assets.length > ASSET_PAGE_SIZE && (
        <TableRow className="bg-secondary/40 hover:bg-secondary/40 dark:hover:bg-secondary/40">
          <TableCell colSpan={3} className="pl-10">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-muted-foreground tabular-nums">
                {assetStart + 1}–{assetEnd} of {assets.length.toLocaleString()} shown{assets.length < total ? ` (${total.toLocaleString()} affected)` : ""}
              </span>
              <Pagination className="mx-0 w-auto justify-end">
                <PaginationContent>
                  <PaginationItem>
                    <PaginationPrevious
                      href="#"
                      aria-disabled={assetPage === 0}
                      className={assetPage === 0 ? "pointer-events-none opacity-40" : undefined}
                      onClick={(e) => {
                        e.preventDefault()
                        if (assetPage > 0) setAssetPage((p) => p - 1)
                      }}
                    />
                  </PaginationItem>
                  <PaginationItem>
                    <PaginationNext
                      href="#"
                      aria-disabled={assetEnd >= assets.length}
                      className={assetEnd >= assets.length ? "pointer-events-none opacity-40" : undefined}
                      onClick={(e) => {
                        e.preventDefault()
                        if (assetEnd < assets.length) setAssetPage((p) => p + 1)
                      }}
                    />
                  </PaginationItem>
                </PaginationContent>
              </Pagination>
            </div>
          </TableCell>
        </TableRow>
      )}
    </>
  )
}

function ErrorList({ errors }: { errors: ReplicationStateError[] }) {
  return (
    <div className="flex flex-col gap-6">
      {groupByClass(errors).map((group) => {
        const errorClass = group[0].errorClass

        return (
          <section key={errorClass}>
            <div className="overflow-hidden rounded-md border border-border [&>[data-slot=table-container]]:overflow-visible">
              <Table className="table-fixed">
                <TableHeader>
                  <TableRow className="hover:bg-transparent dark:hover:bg-transparent">
                    <TableHead colSpan={2} className="rounded-tl-md bg-secondary">
                      <span className="flex items-center gap-2">
                        {readableErrorClass(errorClass)}
                        <Badge variant="outline" className="bg-background font-normal text-foreground">{group.length}</Badge>
                      </span>
                    </TableHead>
                    <TableHead className="w-36 rounded-tr-md bg-secondary text-right">Affected assets</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {group.map((error, i) => (
                    <ErrorTableRows key={i} error={error} />
                  ))}
                </TableBody>
              </Table>
            </div>
          </section>
        )
      })}
    </div>
  )
}

function groupByClass(errors: ReplicationStateError[]) {
  const groups = new Map<string, ReplicationStateError[]>()
  for (const error of errors) groups.set(error.errorClass, [...(groups.get(error.errorClass) ?? []), error])
  return [...groups.values()]
}

export function ReplicationErrorsSheet({
  open,
  onOpenChange,
  errors,
  assetFilter,
  onClearFilter,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  errors: ReplicationStateError[]
  /** Narrows the list to the errors affecting one catalog or storage location. */
  assetFilter?: { name: string; indices: number[] } | null
  onClearFilter?: () => void
}) {
  const filtered = assetFilter ? assetFilter.indices.map((i) => errors[i]).filter(Boolean) : null
  const shown = filtered ?? errors
  const bodyRef = React.useRef<HTMLDivElement>(null)

  React.useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 })
  }, [open, assetFilter])

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" showCloseButton={false} className="w-full gap-0 sm:max-w-[760px]">
        <SheetHeader className="gap-1 px-6 pt-6 pb-4">
          <span className="flex items-center gap-2">
            <SheetTitle className="text-lg leading-6">Replication errors</SheetTitle>
            <SheetClose asChild>
              <Button variant="ghost" size="icon-xs" aria-label="Close" className="-mr-1 ml-auto">
                <CloseIcon className="size-4 text-muted-foreground" />
              </Button>
            </SheetClose>
          </span>
          <SheetDescription className="sr-only">Active replication errors for this failover group</SheetDescription>
        </SheetHeader>

        <div ref={bodyRef} className="flex flex-1 flex-col gap-3 overflow-y-auto px-6 pb-6">
          {errors.length === 0 ? (
            <div className="flex flex-col items-center gap-2 rounded-md border border-border px-6 py-12 text-center">
              <CheckCircleIcon className="size-6 text-[var(--success)]" />
              <p className="text-sm font-semibold text-foreground">No active errors</p>
              <p className="text-sm text-muted-foreground">Replication is running without errors.</p>
            </div>
          ) : (
            <>
              {filtered && assetFilter && (
                <p className="flex flex-wrap items-center gap-x-2 text-sm text-foreground">
                  <span>
                    {plural(filtered.length, ["error", "errors"])} affecting{" "}
                    <code className="break-all font-mono text-[12px]">{assetFilter.name}</code>
                  </span>
                  <Button variant="link" size="xs" className="h-auto p-0 text-sm" onClick={onClearFilter}>
                    Show all {plural(errors.length, ["error", "errors"])}
                  </Button>
                </p>
              )}
              <ErrorList errors={shown} />
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
