import { assertEquals } from "jsr:@std/assert";
import { hasSalesTemplateVariables } from "../render-cron-template.ts";

Deno.test("hasSalesTemplateVariables detects payment_category_summary token", () => {
  assertEquals(hasSalesTemplateVariables("{{payment_category_summary}}"), true);
  assertEquals(
    hasSalesTemplateVariables("Cierre {{time}} {{payment_category_summary}}"),
    true,
  );
  assertEquals(hasSalesTemplateVariables("Mensaje fijo"), false);
});
