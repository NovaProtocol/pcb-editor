// @vitest-environment jsdom
import posthog from "posthog-js/full/no-external"
import { expect, test, vi } from "vitest"
import type { TelemetryInfo } from "../shared/api"
import { identify, startTelemetry } from "../renderer/telemetry"

const INFO: TelemetryInfo = { enabled: true, available: true, token: "phc_test", host: "http://127.0.0.1:9", installId: "install-1", appVersion: "1.2.3" }

test("signing out after turning usage data off keeps it off, and the app's events still say they are the app's", async () => {
  let changed: (info: TelemetryInfo) => void = () => {}
  startTelemetry({
    info: async () => INFO,
    onChanged: (listener) => {
      changed = listener
      return () => {}
    },
  })
  await vi.waitFor(() => expect(posthog.get_distinct_id()).toBe("install-1"))
  expect(posthog.config.mask_all_text).toBe(true)
  expect(posthog.config.mask_all_element_attributes).toBe(true)

  identify({ id: "user_1", email: "ada@example.com", name: "Ada", pictureUrl: null })
  expect(posthog.get_distinct_id()).toBe("user_1")

  changed({ ...INFO, enabled: false, token: "" })
  expect(posthog.has_opted_out_capturing()).toBe(true)

  identify(null)
  expect(posthog.get_distinct_id()).not.toBe("user_1")
  expect(posthog.has_opted_out_capturing()).toBe(true)
  expect(posthog.get_property("surface")).toBe("desktop")
  expect(posthog.get_property("install_id")).toBe("install-1")
})
