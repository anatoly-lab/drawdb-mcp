import { Select } from "@douyinfe/semi-ui";
import { db } from "../../../data/db";
import { databases } from "../../../data/databases";
import { useSettings } from "../../../hooks";
import { useLiveQuery } from "dexie-react-hooks";
import Thumbnail from "../../Thumbnail";
import { useTranslation } from "react-i18next";

/**
 * `database`/`setDatabase` are the BLANK diagram's dialect and nothing else: a
 * template carries its own (see `newDiagramRecord`), so the picker is hidden
 * while one is selected. -1 (nothing picked yet) creates a blank as surely as
 * 0 does, so it shows the picker too.
 *
 * This is also the only place left in the editor where the dialect of an
 * existing session can be changed — Workspace's picker only opens when no
 * diagram loads at all.
 */
export default function New({ selectedTemplateId, setSelectedTemplateId, database, setDatabase }) {
  const { settings } = useSettings();
  const { t } = useTranslation();
  const templates = useLiveQuery(() => db.templates.toArray());

  return (
    <div>
      {selectedTemplateId <= 0 && (
        <div className="flex items-center gap-3 mb-3 px-1">
          <div className="font-semibold shrink-0">{t("pick_db")}:</div>
          <Select
            className="w-56"
            value={database}
            onChange={setDatabase}
            optionList={Object.values(databases).map((x) => ({
              value: x.label,
              label: (
                <div className="flex items-center gap-2">
                  {x.image && <img src={x.image} alt="" className="h-4" />}
                  <span>{x.name}</span>
                </div>
              ),
            }))}
          />
        </div>
      )}
      <div className="grid grid-cols-3 gap-2 overflow-auto px-1">
        <div onClick={() => setSelectedTemplateId(0)}>
          <div
            className={`rounded-md h-[180px] border-2 hover:border-dashed ${
              selectedTemplateId === 0 ? "border-blue-400" : "border-zinc-400"
            }`}
          >
            <Thumbnail i={0} diagram={{}} zoom={0.24} theme={settings.mode} />
          </div>
          <div className="text-center mt-1">{t("blank")}</div>
        </div>
        {templates?.map((temp, i) => (
          <div key={i} onClick={() => setSelectedTemplateId(temp.id)}>
            <div
              className={`rounded-md h-[180px] border-2 hover:border-dashed ${
                selectedTemplateId === temp.id ? "border-blue-400" : "border-zinc-400"
              }`}
            >
              <Thumbnail i={temp.id} diagram={temp} zoom={0.24} theme={settings.mode} />
            </div>
            <div className="text-center mt-1">{temp.title}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
