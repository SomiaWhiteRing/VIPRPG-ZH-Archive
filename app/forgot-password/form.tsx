import { EmailInput } from "@/app/components/auth/auth-input";
import { AuthPageShell } from "@/app/components/auth/auth-page-shell";
import { Button } from "@/app/components/ui/button";
import { FormField } from "@/app/components/ui/form-field";
import { RedirectFeedback } from "@/app/components/ui/redirect-feedback";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { useMessages } from "@/lib/i18n/react";
import { RedirectForm } from "@/app/components/ui/redirect-form";

export function ForgotPasswordForm({ params, nextPath }: { params: Record<string, string | undefined>; nextPath: string }) {
  const t = useMessages();
  return (
    <AuthPageShell
      title={t("auth.forgot")}
      footer={
        <>
          <Link to={`/login?next=${encodeURIComponent(nextPath)}`}>
            {t("auth.backToLogin")}
          </Link>
        </>
      }
    >
      <RedirectFeedback />
      <RedirectForm
        action="/api/auth/password-reset/start"
        preserveLanguage
        method="post"
        className="grid gap-4"
      >
        <input type="hidden" name="next" value={nextPath} />
        <FormField controlId="forgot-password-field-1" label={t("auth.email")}>
          <EmailInput
            id="forgot-password-field-1"
            defaultValue={params.email ?? ""}
            name="email"
            placeholder="name@example.com"
            required
          />
        </FormField>
        <Button type="submit">{t("auth.code.send")}</Button>
      </RedirectForm>
    </AuthPageShell>
  );
}
