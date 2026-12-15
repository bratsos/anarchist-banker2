import { Combobox } from "@base-ui/react/combobox";
import { Check, ChevronsUpDown, Search } from "lucide-react";
import { defaultAsk } from "../core/ai.ts";
import type { ChatModel } from "../core/ai.ts";

const off = { id: "", name: "Off" };
function matchesModel(item: ChatModel, query: string) {
  if (!item.id) return !query.trim() || query.trim().toLowerCase() === "off";
  const text = (item.name + " " + item.id).toLowerCase().replace(/[^a-z0-9]/g, "");
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word.replace(/[^a-z0-9]/g, "")));
}

export default function AskModel({
  models,
  current,
  onChange,
  disabled,
}: {
  models: ChatModel[];
  current: ChatModel | null;
  onChange: (id: string | null) => void;
  disabled: boolean;
}) {
  return (
    <Combobox.Root<ChatModel>
      items={[off, ...models]}
      value={current ?? off}
      disabled={disabled}
      autoHighlight
      itemToStringLabel={(m) => m.name}
      itemToStringValue={(m) => m.id}
      isItemEqualToValue={(item, value) => item.id === value.id}
      filter={matchesModel}
      onValueChange={(item) => {
        if (item) onChange(item.id || null);
      }}
    >
      <Combobox.Trigger type="button" id="model-ask" className="model-trigger" title={current?.id}>
        <span>{current?.name ?? off.name}</span>
        <ChevronsUpDown aria-hidden />
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner sideOffset={5} align="end" className="model-positioner">
          <Combobox.Popup className="model-popup">
            <div className="model-search">
              <Search aria-hidden />
              <Combobox.Input
                placeholder={models.length ? "Search " + models.length + " models…" : "Search models…"}
                aria-label="Search Ask Banker models"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && event.currentTarget.hasAttribute("data-list-empty")) {
                    event.preventDefault();
                    event.preventBaseUIHandler();
                  }
                }}
              />
            </div>
            <Combobox.Empty className="model-empty">No matching ZDR models</Combobox.Empty>
            <Combobox.List className="model-options">
              {(item: ChatModel) => (
                <Combobox.Item key={item.id} value={item} className="model-option">
                  <span className="grow">
                    {item.name}
                    {item.id && <small>{item.id}</small>}
                  </span>
                  {item.id === defaultAsk.id && <small>Default</small>}
                  <Combobox.ItemIndicator>
                    <Check aria-hidden />
                  </Combobox.ItemIndicator>
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
