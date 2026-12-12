import { ToastProvider } from "@/app/components/ui/toast";
import { LoginForm } from "@/app/login/form";
import { ForgotPasswordForm } from "@/app/forgot-password/form";
import { RegisterForm } from "@/app/register/form";
import { Island, type DocumentLocation } from "./island";

const forms = { login: LoginForm, register: RegisterForm, "forgot-password": ForgotPasswordForm };

export function AccountForm({ page, encodedNext, ...location }: DocumentLocation & { page: keyof typeof forms; encodedNext: string }) {
  const Form = forms[page];
  return <Island {...location}><ToastProvider><Form params={{}} nextPath={decodeURIComponent(encodedNext)} /></ToastProvider></Island>;
}
