"use client"

import React from "react";
import { CredentialType } from "@/generated/prisma";
import { useRouter } from "next/navigation";
import { useCreateCredential, useUpdateCredential, useSuspenseCredential } from "../hooks/use-credentials";
import { useUpgradeModal } from "@/hooks/use-upgrade-modal";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import z from "zod";
import Image from "next/image";
import Link from "next/link";
import { getLogoClassName } from "@/lib/logo-utils";


const formSchema = z.object({
    name: z.string().min(1, "Name is Required"),
    type: z.enum(CredentialType),
    value: z.string().optional(),
})

interface CredentialFormProps {
    initialData?: {
        id?: string;
        name: string;
        type: CredentialType;
        value?: string; // Optional because we don't return it from API anymore
    }
};

type FormValues = z.infer<typeof formSchema>;

const credentialTypeOptions = [
    {
        value: CredentialType.ANTHROPIC,
        label: "Anthropic",
        logo: "/logos/anthropic.svg"
    },
    {
        value: CredentialType.GEMINI,
        label: "Google Gemini",
        logo: "/logos/gemini.svg"
    },
    {
        value: CredentialType.OPENAI,
        label: "OpenAI",
        logo: "/logos/openai.svg"
    },
    {
        value: CredentialType.OPENROUTER,
        label: "OpenRouter",
        logo: "/logos/openrouter.svg"
    },
    {
        value: CredentialType.POSTGRES,
        label: "PostgreSQL",
        logo: "/logos/postgres.svg"
    },
    {
        value: CredentialType.MONGODB,
        label: "MongoDB",
        logo: "/logos/mongodb.svg"
    },
    {
        value: CredentialType.EMAIL_GMAIL,
        label: "Gmail (App Password)",
        logo: "/logos/google.svg"
    },
    {
        value: CredentialType.EMAIL_SMTP,
        label: "SMTP Email",
        logo: "/logos/email.svg"
    },
    {
        value: CredentialType.GOOGLE_SHEETS,
        label: "Google Sheets",
        logo: "/logos/google.svg",
        isOAuth: true
    },
    {
        value: CredentialType.STRIPE,
        label: "Stripe",
        logo: "/logos/stripe.svg"
    },
    {
        value: CredentialType.HTTP_AUTH,
        label: "HTTP Auth",
        logo: "/logos/http.svg"
    }
]

const getNameHelperText = (type: CredentialType) => {
    switch (type) {
        case CredentialType.POSTGRES:
            return "Enter your PostgreSQL username";
        case CredentialType.EMAIL_GMAIL:
            return "Your Gmail address (e.g., you@gmail.com)";
        case CredentialType.EMAIL_SMTP:
            return "A friendly name to identify this SMTP credential";
        case CredentialType.STRIPE:
            return "My Stripe Account";
        default:
            return undefined;
    }
};

const getValueHelperText = (type: CredentialType) => {
    switch (type) {
        case CredentialType.POSTGRES:
            return "Enter your PostgreSQL password";
        case CredentialType.MONGODB:
            return "Full connection string: mongodb+srv://user:password@cluster.mongodb.net";
        case CredentialType.EMAIL_GMAIL:
            return "16-character app password from Google Account → Security → App passwords";
        case CredentialType.EMAIL_SMTP:
            return undefined; // Handled by specific fields
        case CredentialType.STRIPE:
            return "Signing secret starting with 'whsec_'";
        case CredentialType.HTTP_AUTH:
            return `{"Authorization": "Bearer ..."}`;
        default:
            return undefined;
    }
};

const getValuePlaceholder = (type: CredentialType, isEdit: boolean) => {
    switch (type) {
        case CredentialType.GEMINI:
            return isEdit ? "Paste the new API Key here" : "Paste your API Key here";
        case CredentialType.ANTHROPIC:
            return isEdit ? "Paste the new API Key here" : "Paste your API Key here";
        case CredentialType.OPENAI:
            return isEdit ? "Paste the new API Key here" : "Paste your API Key here";
        case CredentialType.OPENROUTER:
            return isEdit ? "Paste the new API Key here" : "Paste your API Key here";
        case CredentialType.POSTGRES:
            return isEdit ? "Paste the new password here" : "Your PostgreSQL password";
        case CredentialType.MONGODB:
            return isEdit ? "Paste the new connection string here" : "mongodb+srv://user:password@cluster.mongodb.net";
        case CredentialType.EMAIL_GMAIL:
            return isEdit ? "Paste the new app password here" : "xxxx xxxx xxxx xxxx (16-character app password)";
        case CredentialType.EMAIL_SMTP:
            return ""; // Handled separately
        case CredentialType.STRIPE:
            return isEdit ? "Paste the new signing secret here" : "whsec_...";
        default:
            return isEdit ? "Paste the new API Key here" : "Paste your API Key here";
    }
};

const getNamePlaceholder = (type: CredentialType) => {
    switch (type) {
        case CredentialType.POSTGRES:
            return "postgres_user";
        case CredentialType.EMAIL_GMAIL:
            return "your-email@gmail.com";
        case CredentialType.EMAIL_SMTP:
            return "My SMTP Server";
        default:
            return "Credential Name";
    }
};

// SMTP Configuration Interface
interface SmtpConfig {
    host: string;
    port: number;
    username: string;
    password: string;
    from: string;
    secure: boolean;
}

const defaultSmtpConfig: SmtpConfig = {
    host: "",
    port: 587,
    username: "",
    password: "",
    from: "",
    secure: false,
};

export const CredentialForm = ({
    initialData
}: CredentialFormProps) => {

    const router = useRouter();
    const createCredential = useCreateCredential();
    const updateCredential = useUpdateCredential();
    const { handleError, modal } = useUpgradeModal();

    const isEdit = !!initialData?.id;

    const form = useForm<FormValues>({
        resolver: zodResolver(formSchema),
        defaultValues: initialData || {
            name: "",
            type: CredentialType.GEMINI,
            value: "",
        },
    });

    const watchType = form.watch("type");
    const watchValue = form.watch("value");

    // Local state for SMTP fields
    const [smtpConfig, setSmtpConfig] = React.useState<SmtpConfig>(defaultSmtpConfig);

    // Effect to parse initial value or update when switching to SMTP
    React.useEffect(() => {
        if (watchType === CredentialType.EMAIL_SMTP) {
            if (watchValue && typeof watchValue === 'string' && watchValue.length > 0) {
                try {
                    // Try to parse existing value
                    const parsed = JSON.parse(watchValue);
                    // Validate minimal shape (simple check)
                    if (typeof parsed === 'object' && parsed !== null) {
                        setSmtpConfig({ ...defaultSmtpConfig, ...parsed });
                    }
                } catch (e) {
                    setSmtpConfig(defaultSmtpConfig);
                }
            }
        }
    }, [watchType, watchValue]); // Only run when type changes, or on mount (if type is SMTP)

    // Helper to update specific SMTP field and sync to form value
    const updateSmtpField = (field: keyof SmtpConfig, value: any) => {
        const newConfig = { ...smtpConfig, [field]: value };
        setSmtpConfig(newConfig);
        form.setValue("value", JSON.stringify(newConfig));
    };

    const onSubmit = async (values: FormValues) => {
        if (isEdit && initialData?.id) {
            try {
                // Remove value if it's empty string (meaning unchanged)
                const payload = { ...values };
                if (!payload.value) {
                    delete payload.value;
                }

                await updateCredential.mutateAsync({
                    id: initialData?.id,
                    ...payload,
                });
                router.push("/credentials");
            } catch (error) {
                handleError(error);
            }
        } else {
            if (!values.value) {
                form.setError("value", { message: "Value is required for new credentials" });
                return;
            }
            // For creation, we know value is present (checked above) but TS might need help
            await createCredential.mutateAsync(values as any, {
                onSuccess: () => {
                    router.push("/credentials");
                },
                onError: (error) => {
                    handleError(error);
                }
            });
        }
    }

    return (
        <>
            {modal}
            <Card>
                <CardHeader>
                    <CardTitle>{isEdit ? "Edit Credential" : "Create New Credential"}</CardTitle>
                    <CardDescription>
                        {isEdit ? "Update your API key or credential data" : "Add a new API key or credential to your account"}
                    </CardDescription>
                </CardHeader>
                <CardContent>
                    <Form {...form}>
                        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
                            <FormField
                                control={form.control}
                                name="type"
                                render={({ field }) => (
                                    <FormItem>
                                        <FormLabel>Type</FormLabel>
                                        <Select onValueChange={(val) => {
                                            field.onChange(val);
                                            // Clear value if switching types (optional, but good for cleanliness)
                                            // form.setValue("value", ""); 
                                        }} value={field.value}>
                                            <FormControl>
                                                <SelectTrigger className="w-full">
                                                    <SelectValue placeholder="Select a type" />
                                                </SelectTrigger>
                                            </FormControl>
                                            <SelectContent>
                                                {credentialTypeOptions.map((option) => (
                                                    <SelectItem key={option.value} value={option.value}>
                                                        <div className="flex items-center gap-2">
                                                            <Image src={option.logo} alt={option.label} width={16} height={16} className={getLogoClassName(option.logo)} />
                                                            <span>{option.label}</span>
                                                        </div>
                                                    </SelectItem>
                                                ))}
                                            </SelectContent>
                                        </Select>
                                        <FormMessage />
                                    </FormItem>
                                )}
                            />
                            <FormField
                                control={form.control}
                                name="name"
                                render={({ field }) => (
                                    <FormItem>
                                        <FormLabel>
                                            {watchType === CredentialType.POSTGRES ? "Username" : "Name"}
                                        </FormLabel>
                                        <FormControl>
                                            <Input placeholder={getNamePlaceholder(watchType)} {...field} />
                                        </FormControl>
                                        {getNameHelperText(watchType) && (
                                            <FormDescription>{getNameHelperText(watchType)}</FormDescription>
                                        )}
                                        <FormMessage />
                                    </FormItem>
                                )}
                            />

                            {watchType === CredentialType.GOOGLE_SHEETS ? (
                                <div className="space-y-4 border p-4 rounded-md bg-gray-50 dark:bg-gray-800">
                                    <h3 className="font-medium text-sm">Google Sheets OAuth</h3>
                                    <p className="text-sm text-muted-foreground">
                                        Connect your Google account to allow the application to create and edit spreadsheets on your behalf.
                                    </p>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        onClick={() => {
                                            window.location.href = "/api/auth/google-sheets";
                                        }}
                                        className="w-full bg-white hover:bg-gray-50 text-gray-700 border-gray-300"
                                    >
                                        <Image src="/logos/google.svg" alt="Google Sheets" width={20} height={20} className="mr-2" />
                                        Connect Google Account
                                    </Button>
                                    <p className="text-xs text-muted-foreground">
                                        You will be redirected to Google to authorize access. After connecting, a credential will be automatically created.
                                    </p>
                                </div>
                            ) : watchType === CredentialType.EMAIL_SMTP ? (
                                <div className="space-y-4 !border !border-gray-200 dark:!border-gray-700 p-4 rounded-md bg-card">
                                    <h3 className="font-medium text-sm">SMTP Configuration</h3>

                                    <div className="grid grid-cols-2 gap-4">
                                        <div className="space-y-2">
                                            <FormLabel>Host</FormLabel>
                                            <FormControl>
                                                <Input
                                                    value={smtpConfig.host}
                                                    onChange={(e) => updateSmtpField("host", e.target.value)}
                                                    placeholder="smtp.example.com"
                                                    className="!bg-white dark:!bg-gray-700 !border-gray-300 dark:!border-gray-600 focus-visible:!border-gray-400 dark:focus-visible:!border-gray-500 focus-visible:!ring-gray-400/50 dark:focus-visible:!ring-gray-500/50"
                                                />
                                            </FormControl>
                                        </div>
                                        <div className="space-y-2">
                                            <FormLabel>Port</FormLabel>
                                            <FormControl>
                                                <Input
                                                    type="number"
                                                    value={smtpConfig.port}
                                                    onChange={(e) => {
                                                        const rawValue = e.target.value;
                                                        if (rawValue === "") {
                                                            // allow empty input to let user delete the value
                                                            updateSmtpField("port", undefined);
                                                            return;
                                                        }
                                                        const val = parseInt(rawValue);
                                                        if (!isNaN(val)) {
                                                            // Clamp to valid port range
                                                            const clamped = Math.max(1, Math.min(65535, val));
                                                            updateSmtpField("port", clamped);
                                                        }
                                                    }}
                                                    placeholder="587"
                                                    className="!bg-white dark:!bg-gray-700 !border-gray-300 dark:!border-gray-600 focus-visible:!border-gray-400 dark:focus-visible:!border-gray-500 focus-visible:!ring-gray-400/50 dark:focus-visible:!ring-gray-500/50"
                                                />
                                            </FormControl>
                                        </div>
                                    </div>

                                    <div className="grid grid-cols-2 gap-4">
                                        <div className="space-y-2">
                                            <FormLabel>Username</FormLabel>
                                            <FormControl>
                                                <Input
                                                    value={smtpConfig.username}
                                                    onChange={(e) => updateSmtpField("username", e.target.value)}
                                                    placeholder="user@example.com"
                                                    className="!bg-white dark:!bg-gray-700 !border-gray-300 dark:!border-gray-600 focus-visible:!border-gray-400 dark:focus-visible:!border-gray-500 focus-visible:!ring-gray-400/50 dark:focus-visible:!ring-gray-500/50"
                                                />
                                            </FormControl>
                                        </div>
                                        <div className="space-y-2">
                                            <FormLabel>Password</FormLabel>
                                            <FormControl>
                                                <Input
                                                    type="password"
                                                    value={smtpConfig.password}
                                                    onChange={(e) => updateSmtpField("password", e.target.value)}
                                                    placeholder="••••••••"
                                                    className="!bg-white dark:!bg-gray-700 !border-gray-300 dark:!border-gray-600 focus-visible:!border-gray-400 dark:focus-visible:!border-gray-500 focus-visible:!ring-gray-400/50 dark:focus-visible:!ring-gray-500/50"
                                                />
                                            </FormControl>
                                        </div>
                                    </div>

                                    <div className="grid grid-cols-2 gap-4">
                                        <div className="space-y-2">
                                            <FormLabel>From Address</FormLabel>
                                            <FormControl>
                                                <Input
                                                    value={smtpConfig.from}
                                                    onChange={(e) => updateSmtpField("from", e.target.value)}
                                                    placeholder="sender@example.com"
                                                    className="!bg-white dark:!bg-gray-700 !border-gray-300 dark:!border-gray-600 focus-visible:!border-gray-400 dark:focus-visible:!border-gray-500 focus-visible:!ring-gray-400/50 dark:focus-visible:!ring-gray-500/50"
                                                />
                                            </FormControl>
                                        </div>
                                        <div className="space-y-2 flex flex-col justify-end pb-2">
                                            <div className="flex items-center space-x-2">
                                                <input
                                                    type="checkbox"
                                                    id="secure"
                                                    className="h-4 w-4 rounded !border-gray-300 dark:!border-gray-600 text-primary focus:ring-primary"
                                                    checked={smtpConfig.secure}
                                                    onChange={(e) => updateSmtpField("secure", e.target.checked)}
                                                />
                                                <label
                                                    htmlFor="secure"
                                                    className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
                                                >
                                                    Secure Connection (SSL/TLS)
                                                </label>
                                            </div>
                                        </div>
                                    </div>
                                    {/* Hidden input to ensure validation works if needed, though we update value manually */}
                                </div>
                            ) : (
                                <FormField
                                    control={form.control}
                                    name="value"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>
                                                {watchType === CredentialType.POSTGRES ? "Password" :
                                                    watchType === CredentialType.MONGODB ? "Connection String" : "Value"}
                                            </FormLabel>
                                            <FormControl>
                                                <Input
                                                    type="password"
                                                    placeholder={getValuePlaceholder(watchType, isEdit)}
                                                    {...field}
                                                    value={field.value || ""}
                                                />
                                            </FormControl>
                                            {getValueHelperText(watchType) && (
                                                <FormDescription>{getValueHelperText(watchType)}</FormDescription>
                                            )}
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                            )}

                            <div className="flex gap-4">
                                <Button
                                    type="submit"
                                    disabled={createCredential.isPending || updateCredential.isPending}
                                >
                                    {isEdit ? "Update" : "Create"}
                                </Button>
                                <Button
                                    type="button"
                                    variant="outline"
                                    asChild
                                >
                                    <Link href="/credentials" prefetch>
                                        Cancel
                                    </Link>
                                </Button>
                            </div>
                        </form>
                    </Form>
                </CardContent>
            </Card>
        </>
    )
};

export const CredentialView = ({ credentialId }: { credentialId: string }) => {

    const { data: credential } = useSuspenseCredential(credentialId);

    return <CredentialForm initialData={credential} />

};