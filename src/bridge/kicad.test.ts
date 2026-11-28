import { afterEach, expect, it, vi } from "vitest";
const mocks=vi.hoisted(()=>({invoke:vi.fn(),isTauri:vi.fn(()=>true)}));
vi.mock("@tauri-apps/api/core",()=>mocks);
import { kicad } from "./kicad";
afterEach(()=>vi.clearAllMocks());
it("sends global filtering and sorting together with the requested page",async()=>{
  mocks.invoke.mockResolvedValue({entries:[],total:0});
  await kicad.search("footprint","connector",50,50,{pinCount:24,sortBy:"pins",sortDirection:"desc"});
  expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith("kicad_search",{kind:"footprint",query:"connector",offset:50,limit:50,options:{pinCount:24,sortBy:"pins",sortDirection:"desc"}});
});
it("keeps default searches compatible with optional native options",async()=>{
  await kicad.search("symbol","");
  expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith("kicad_search",{kind:"symbol",query:"",offset:0,limit:100,options:{}});
});
