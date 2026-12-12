import { EmailInput, PasswordInput } from "@/app/components/auth/auth-input";
import { AuthPageShell } from "@/app/components/auth/auth-page-shell";
import { FormField } from "@/app/components/ui/form-field";
import { RedirectFeedback } from "@/app/components/ui/redirect-feedback";
import { Rm2kButton } from "@/app/components/ui/rm2k-button";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { useMessages } from "@/lib/i18n/react";
import { RedirectForm } from "@/app/components/ui/redirect-form";

export function LoginForm({ params, nextPath }: { params: Record<string, string | undefined>; nextPath: string }) {
  const t = useMessages();
  return (
    <AuthPageShell
      title={t("core.login")}
      footer={
        <>
          <Link to={`/register?next=${encodeURIComponent(nextPath)}`}>
            {t("auth.register")}
          </Link>
          <Link to={`/forgot-password?next=${encodeURIComponent(nextPath)}`}>
            {t("auth.forgot")}
          </Link>
        </>
      }
    >
      <RedirectFeedback success={{ reset: t("auth.reset.done"), accountDeleted: t("auth.deleted") }} />

      <RedirectForm action="/api/auth/login" responseType="json" preserveLanguage method="post" className="grid gap-4">
        <input type="hidden" name="next" value={nextPath} />
        <FormField controlId="login-field-1" label={t("auth.email")}>
          <EmailInput
            id="login-field-1"
            defaultValue={params.email ?? ""}
            name="email"
            placeholder={undefined}
            required
          />
        </FormField>
        <FormField controlId="login-field-2" label={t("auth.password")}>
          <PasswordInput id="login-field-2" name="password" required />
        </FormField>
        <Rm2kButton type="submit">{t("core.login")}</Rm2kButton>
      </RedirectForm>
    </AuthPageShell>
  );
}
