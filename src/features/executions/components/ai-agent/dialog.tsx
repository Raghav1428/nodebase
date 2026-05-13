"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { ChevronDownIcon, InfoIcon, Settings2Icon } from "lucide-react";
import { useEffect } from "react";
import { useForm } from "react-hook-form";
import z from "zod";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";

const formSchema = z.object({
  variableName: z
    .string()
    .min(1, "Variable name is required")
    .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, {
      message:
        "Variable name must start with a letter or underscore and can only contain letters, numbers, and underscores",
    }),
  maxIterations: z.number().min(1).max(50),
  tokenBudget: z.number().min(500).max(128000),
  trimStrategy: z.enum(["heuristic", "none"]),
  exposeMemoryAsTools: z.boolean(),
});

export type AiAgentFormValues = z.infer<typeof formSchema>;

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (values: AiAgentFormValues) => void;
  defaultValues?: Partial<AiAgentFormValues>;
}

export const AiAgentDialog = ({
  open,
  onOpenChange,
  onSubmit,
  defaultValues = {},
}: Props) => {
  const form = useForm<AiAgentFormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      variableName: defaultValues.variableName || "",
      maxIterations: defaultValues.maxIterations || 10,
      tokenBudget: defaultValues.tokenBudget || 8000,
      trimStrategy: defaultValues.trimStrategy || "heuristic",
      exposeMemoryAsTools: defaultValues.exposeMemoryAsTools || false,
    },
  });

  const watchVariableName = form.watch("variableName") || "agent";
  const watchTokenBudget = form.watch("tokenBudget");
  const watchMaxIterations = form.watch("maxIterations");

  useEffect(() => {
    if (open) {
      form.reset({
        variableName: defaultValues.variableName || "",
        maxIterations: defaultValues.maxIterations || 10,
        tokenBudget: defaultValues.tokenBudget || 8000,
        trimStrategy: defaultValues.trimStrategy || "heuristic",
        exposeMemoryAsTools: defaultValues.exposeMemoryAsTools || false,
      });
    }
  }, [open, defaultValues, form]);

  const handleSubmit = (values: AiAgentFormValues) => {
    onSubmit(values);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            AI Agent Configuration
            <HoverCard>
              <HoverCardTrigger asChild>
                <button
                  type="button"
                  className="inline-flex items-center justify-center rounded-full text-muted-foreground hover:text-foreground transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label="Connection points info"
                >
                  <InfoIcon className="h-4 w-4" />
                </button>
              </HoverCardTrigger>
              <HoverCardContent
                side="right"
                align="start"
                className="w-72 border border-white/10 bg-background/40 backdrop-blur-md shadow-2xl text-foreground"
              >
                <p className="text-sm font-medium mb-2">Connection Points:</p>
                <div className="flex items-center gap-2">
                  <div className="w-3 h-3 shrink-0" />
                  <span className="text-sm">
                    <strong>Chat Model</strong> — Connect to any AI chat model
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-3 h-3 shrink-0" />
                  <span className="text-sm">
                    <strong>Memory</strong> — Connect Postgres or MongoDB chat
                    memory
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-3 h-3 shrink-0" />
                  <span className="text-sm">
                    <strong>Tools</strong> — Connect to any external tools
                  </span>
                </div>
              </HoverCardContent>
            </HoverCard>
          </DialogTitle>
          <DialogDescription>
            Configure the AI Agent hub node. Connect chat models, memory, and
            tools to enable agent capabilities.
          </DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form
            onSubmit={form.handleSubmit(handleSubmit)}
            className="space-y-6 mt-4"
          >
            <FormField
              control={form.control}
              name="variableName"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Variable Name</FormLabel>
                  <FormControl>
                    <Input placeholder="myAgent" {...field} />
                  </FormControl>
                  <Collapsible>
                    <CollapsibleTrigger className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors group">
                      <ChevronDownIcon className="h-3 w-3 transition-transform group-data-[state=open]:rotate-180" />
                      <span>Output Variables</span>
                    </CollapsibleTrigger>
                    <CollapsibleContent>
                      <div className="mt-2 space-y-1 rounded-md border bg-muted/40 p-3">
                        <p className="text-xs font-mono text-muted-foreground">
                          {`{{${watchVariableName}.response}}`}
                          <span className="ml-2 text-[10px] text-muted-foreground/70">
                            — Final answer
                          </span>
                        </p>
                        <p className="text-xs font-mono text-muted-foreground">
                          {`{{${watchVariableName}.model}}`}
                          <span className="ml-2 text-[10px] text-muted-foreground/70">
                            — Model used
                          </span>
                        </p>
                        <p className="text-xs font-mono text-muted-foreground">
                          {`{{${watchVariableName}.provider}}`}
                          <span className="ml-2 text-[10px] text-muted-foreground/70">
                            — Provider type
                          </span>
                        </p>
                        <p className="text-xs font-mono text-muted-foreground">
                          {`{{${watchVariableName}.iterations}}`}
                          <span className="ml-2 text-[10px] text-muted-foreground/70">
                            — Steps taken
                          </span>
                        </p>
                        <p className="text-xs font-mono text-muted-foreground">
                          {`{{${watchVariableName}.limitReached}}`}
                          <span className="ml-2 text-[10px] text-muted-foreground/70">
                            — Hit max iterations?
                          </span>
                        </p>
                        <p className="text-xs font-mono text-muted-foreground">
                          {`{{${watchVariableName}.toolsUsed}}`}
                          <span className="ml-2 text-[10px] text-muted-foreground/70">
                            — Tools called
                          </span>
                        </p>
                        <p className="text-xs font-mono text-muted-foreground">
                          {`{{${watchVariableName}.chatHistoryLength}}`}
                          <span className="ml-2 text-[10px] text-muted-foreground/70">
                            — Messages loaded
                          </span>
                        </p>
                        <p className="text-xs font-mono text-muted-foreground">
                          {`{{json ${watchVariableName}.structuredOutput}}`}
                          <span className="ml-2 text-[10px] text-muted-foreground/70">
                            — Parsed output
                          </span>
                        </p>
                      </div>
                    </CollapsibleContent>
                  </Collapsible>
                  <FormMessage />
                </FormItem>
              )}
            />

            <Separator />

            {/* Agent Settings Section */}
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Settings2Icon className="h-4 w-4 text-muted-foreground" />
                <h4 className="text-sm font-medium">Agent Settings</h4>
              </div>
              <p className="text-xs text-muted-foreground">
                Control the ReAct loop behavior and memory management.
              </p>
            </div>

            <FormField
              control={form.control}
              name="maxIterations"
              render={({ field }) => (
                <FormItem>
                  <div className="flex items-center justify-between">
                    <FormLabel>Max Iterations</FormLabel>
                    <span className="text-sm font-mono text-muted-foreground tabular-nums">
                      {watchMaxIterations}
                    </span>
                  </div>
                  <FormControl>
                    <Slider
                      min={1}
                      max={50}
                      step={1}
                      value={[field.value]}
                      onValueChange={([v]) => field.onChange(v)}
                    />
                  </FormControl>
                  <FormDescription>
                    Maximum reasoning steps before the agent stops. Higher
                    values allow more complex multi-step tasks.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="tokenBudget"
              render={({ field }) => (
                <FormItem>
                  <div className="flex items-center justify-between">
                    <FormLabel>Token Budget</FormLabel>
                    <span className="text-sm font-mono text-muted-foreground tabular-nums">
                      {watchTokenBudget.toLocaleString()}
                    </span>
                  </div>
                  <FormControl>
                    <Slider
                      min={500}
                      max={128000}
                      step={500}
                      value={[field.value]}
                      onValueChange={([v]) => field.onChange(v)}
                    />
                  </FormControl>
                  <FormDescription>
                    Maximum estimated tokens for message history. Older messages
                    are trimmed when exceeded.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="trimStrategy"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Trim Strategy</FormLabel>
                  <Select onValueChange={field.onChange} value={field.value}>
                    <FormControl>
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder="Select a strategy" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value="heuristic">
                        Heuristic (recommended)
                      </SelectItem>
                      <SelectItem value="none">
                        None — keep all messages
                      </SelectItem>
                    </SelectContent>
                  </Select>
                  <FormDescription>
                    How to handle long conversations. Heuristic trims oldest
                    messages while preserving the system prompt and latest turn.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="exposeMemoryAsTools"
              render={({ field }) => (
                <FormItem>
                  <div className="flex items-center justify-between gap-4 rounded-lg border p-4">
                    <FormLabel className="text-sm">
                      Expose Memory as Tools
                    </FormLabel>
                    <FormControl>
                      <Switch
                        checked={field.value}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                  </div>
                  <FormDescription className="space-y-2">
                    <span className="block">
                      When on, the model also gets{" "}
                      <code className="text-xs font-mono bg-muted px-1 rounded">
                        query_chat_history
                      </code>{" "}
                      (re-fetch stored messages, including past user and
                      assistant rows) and{" "}
                      <code className="text-xs font-mono bg-muted px-1 rounded">
                        save_note
                      </code>{" "}
                      (write to the database during the run). Uses extra steps
                      and tokens; turn off if you only want automatic load/save.
                    </span>
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <DialogFooter className="mt-4">
              <Button type="submit">Save</Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
};
