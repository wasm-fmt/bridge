//! Interpret wit-bindgen's lift/lower instructions. Operands are Go expressions.
//! The instruction stream supplies the flat slots, case order and memory offsets.
//! The mappings to Request, Update and EmbeddedRequest belong to the Go FDK.

use std::mem;

use anyhow::{Context, Result, bail, ensure};
use wit_bindgen_core::{
    abi::{self, AbiVariant, Bindgen, Bitcast, Instruction, LiftLower},
    wit_parser::{
        Alignment, ArchitectureSize, Function, Handle, Record, Resolve, SizeAlign, Type,
        TypeDefKind, Variant,
    },
};

use super::WorldAbi;

#[derive(Default)]
pub(super) struct FunctionBody {
    pub code: String,
    pub words: usize,
}

struct Block {
    code: String,
    values: Vec<String>,
}

impl Block {
    fn value(&self) -> Result<&str> {
        let [value] = self.values.as_slice() else {
            bail!("expected one block value")
        };
        Ok(value)
    }
}

struct Emitter<'a> {
    sizes: &'a SizeAlign,
    import: Option<&'a Function>,
    body: FunctionBody,
    parents: Vec<String>,
    blocks: Vec<Block>,
    edit_stride: Option<usize>,
    error: Option<anyhow::Error>,
}

impl FunctionBody {
    pub fn generate(abi: &WorldAbi<'_>, func: &Function, variant: AbiVariant) -> Result<Self> {
        let import = variant == AbiVariant::GuestImport;
        let direction = if import {
            LiftLower::LowerArgsLiftResults
        } else {
            LiftLower::LiftArgsLowerResults
        };
        let mut emitter = Emitter {
            sizes: &abi.sizes,
            import: import.then_some(func),
            body: Self::default(),
            parents: Vec::new(),
            blocks: Vec::new(),
            edit_stride: None,
            error: None,
        };
        abi::call(
            abi.resolve,
            abi.world,
            variant,
            direction,
            func,
            &mut emitter,
            false,
        );
        if let Some(error) = emitter.error {
            return Err(error);
        }
        ensure!(
            emitter.blocks.is_empty() && emitter.body.words > 0,
            "incomplete TinyGo function"
        );
        emitter.body.code = emitter
            .body
            .code
            .lines()
            .filter(|line| !line.trim().is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        Ok(emitter.body)
    }
}

impl Bindgen for Emitter<'_> {
    type Operand = String;

    fn sizes(&self) -> &SizeAlign {
        self.sizes
    }

    fn is_list_canonical(&self, _: &Resolve, element: &Type) -> bool {
        *element == Type::U8
    }

    fn return_pointer(&mut self, size: ArchitectureSize, align: Alignment) -> String {
        if align.align_wasm32() > 4 {
            self.error = Some(anyhow::anyhow!(
                "return area requires more than word alignment"
            ));
        }
        self.body.words = size.size_wasm32().div_ceil(4);
        "out".into()
    }

    fn push_block(&mut self) {
        self.parents.push(mem::take(&mut self.body.code));
    }

    fn finish_block(&mut self, operands: &mut Vec<String>) {
        let code = mem::replace(&mut self.body.code, self.parents.pop().unwrap());
        self.blocks.push(Block {
            code,
            values: mem::take(operands),
        });
    }

    fn emit(
        &mut self,
        resolve: &Resolve,
        inst: &Instruction<'_>,
        ops: &mut Vec<String>,
        results: &mut Vec<String>,
    ) {
        // Bindgen is infallible. Keep its operand stack balanced after the first
        // unsupported instruction, then report that error without writing a file.
        if self.error.is_none() {
            self.error = self.instruction(resolve, inst, ops, results).err();
        }
        if self.error.is_some() {
            results.resize(inst.results_len(), String::new());
        }
    }
}

impl Emitter<'_> {
    fn line(&mut self, code: impl AsRef<str>) {
        self.body.code.push_str(code.as_ref());
        self.body.code.push('\n');
    }

    fn take_blocks<const N: usize>(&mut self) -> Result<[Block; N]> {
        let start = self
            .blocks
            .len()
            .checked_sub(N)
            .context("missing ABI block")?;
        self.blocks
            .split_off(start)
            .try_into()
            .map_err(|_| anyhow::anyhow!("invalid ABI block count"))
    }

    fn instruction(
        &mut self,
        resolve: &Resolve,
        inst: &Instruction<'_>,
        op: &[String],
        dst: &mut Vec<String>,
    ) -> Result<()> {
        use Instruction::*;
        match inst {
            GetArg { nth } => {
                let arg = match self.import {
                    None => format!("a{nth}"),
                    Some(func) => match func.params[*nth].name.as_str() {
                        "source" => "req.Source".into(),
                        "filename" => "req.Filename".into(),
                        "line-width" => "req.LineWidth".into(),
                        name => bail!("unsupported embedded argument {name}"),
                    },
                };
                dst.push(arg);
            }
            I32Const { val } => dst.push(val.to_string()),
            ConstZero { tys } => dst.resize(tys.len(), "0".into()),
            Bitcasts { casts }
                if casts
                    .iter()
                    .all(|c| matches!(c, Bitcast::PToI32 | Bitcast::None)) =>
            {
                dst.extend_from_slice(op)
            }
            U32FromI32 | I32FromU32 | Flush { .. } => dst.extend_from_slice(op),
            VariantPayloadName => dst.push("payload".into()),
            HandleLift {
                name: "config",
                handle: Handle::Borrow(_),
                ..
            } => dst.push(op[0].clone()),
            HandleLower {
                name: "config",
                handle: Handle::Own(_),
                ..
            } => dst.push(format!("newConfig({})", op[0])),
            ListCanonLift {
                element: Type::U8, ..
            } => dst.push(format!("argument({}, {})", op[0], op[1])),
            StringLift => {
                let lift = if self.import.is_some() {
                    "readText"
                } else {
                    "argument"
                };
                dst.push(format!("{lift}({}, {})", op[0], op[1]));
            }
            StringLower { realloc } => {
                let text = &op[0];
                let ptr = if realloc.is_some() {
                    format!("hold([]byte({text}))")
                } else {
                    format!("unsafe.Pointer(unsafe.StringData({text}))")
                };
                dst.extend([ptr, format!("uint32(len({text}))")]);
            }
            IterBasePointer => dst.push("entry".into()),
            IterElem { .. } => dst.push("item".into()),
            I32Load { offset } | PointerLoad { offset } | LengthLoad { offset } => {
                dst.push(format!(
                    "binary.LittleEndian.Uint32({}[{}:])",
                    op[0],
                    offset.size_wasm32()
                ));
            }
            I32Load8U { offset } => dst.push(format!("{}[{}]", op[0], offset.size_wasm32())),
            I32Store { offset } | PointerStore { offset } | LengthStore { offset } => {
                self.line(format!(
                    "binary.LittleEndian.PutUint32({}[{}:], {})",
                    op[1],
                    offset.size_wasm32(),
                    op[0]
                ));
            }
            I32Store8 { offset } => {
                self.line(format!("{}[{}] = {}", op[1], offset.size_wasm32(), op[0]))
            }
            ListLift { element, .. } => {
                let [item] = self.take_blocks()?;
                let size = self.sizes.size(element).size_wasm32();
                ensure!(size > 0, "empty list element");
                self.line(format!(
                    "raw := listArgument({}, {}, {size})
                     items := make([]TextRange, {})
                     for i := range items {{
                         entry := raw[i*{size}:]
                         {}
                         items[i] = {}
                     }}",
                    op[0],
                    op[1],
                    op[1],
                    item.code,
                    item.value()?
                ));
                dst.push("items".into());
            }
            ListLower { element, .. } => {
                let [item] = self.take_blocks()?;
                let size = self.sizes.size(element).size_wasm32();
                ensure!(size > 0, "empty list element");
                self.edit_stride = Some(size);
                self.line(format!(
                    "data := make([]byte, len({0})*{size})
                     for i, item := range {0} {{
                         entry := data[i*{size}:]
                         {1}
                     }}",
                    op[0], item.code
                ));
                dst.extend(["hold(data)".into(), format!("uint32(len({}))", op[0])]);
            }
            RecordLift { name, record, .. } => dst.push(lift_record(name, record, op)?),
            RecordLower { name, record, .. } => {
                for field in &record.fields {
                    let member = record_field(name, &field.name)?;
                    dst.push(format!("{}.{member}", op[0]));
                }
            }
            OptionLift { payload, .. } => dst.push(self.lift_option(resolve, payload, &op[0])?),
            OptionLower {
                payload: Type::U32, ..
            } => dst.extend(self.lower_width(&op[0])?),
            VariantLift {
                name: "settings",
                variant,
                ..
            } => dst.push(self.lift_settings(variant, &op[0])?),
            VariantLower {
                name: "update",
                variant,
                ..
            } => self.lower_update(variant, &op[0])?,
            CallInterface { func, .. } => {
                let call = match func.name.as_str() {
                    "register-config" => "registerConfig",
                    "format" => "engine.FormatRequest",
                    _ => bail!("unsupported formatter operation"),
                };
                self.line(format!("payload, err := {call}({})", op.join(", ")));
                dst.push("payload".into());
            }
            ResultLower { .. } => {
                let [ok, err] = self.take_blocks()?;
                if let Some(size) = self.edit_stride {
                    self.line(format!(
                        "if err == nil && len(payload.Edits) > int(^uint(0)>>1)/{size} {{
                            err = errors.New(\"too many edits\")
                        }}"
                    ));
                }
                self.line(format!(
                    "if err != nil {{\npayload := diagnostic(err)\n{}\n}} else {{\n{}\n}}",
                    err.code, ok.code
                ));
            }
            CallWasm { .. } => {
                let (pointer, args) = op.split_last().context("missing import return pointer")?;
                self.line(format!(
                    "wasmFormatEmbedded({}, unsafe.Pointer(&{pointer}[0]))\nruntime.KeepAlive(req)",
                    args.join(", ")
                ));
            }
            ResultLift { .. } => {
                let [ok, error] = self.take_blocks()?;
                dst.push(format!(
                    "switch {} {{
                     case 0:
                         {}
                         return {}, nil
                     case 1:
                         {}
                         return EmbeddedResult{{}}, errors.New({})
                     default: panic(\"invalid result discriminant\")
                     }}",
                    op[0],
                    ok.code,
                    ok.value()?,
                    error.code,
                    error.value()?
                ));
            }
            Return { .. } if self.import.is_none() => {
                self.line(format!("return address({})", op[0]))
            }
            Return { .. } => self.line(&op[0]),
            _ => bail!("unsupported TinyGo ABI instruction {inst:?}"),
        }
        Ok(())
    }

    // A named FDK variant has a fixed set of semantic alternatives. WIT
    // determines their order and the ABI instructions for each payload.
    fn variant_blocks<const N: usize>(&mut self, variant: &Variant) -> Result<[Block; N]> {
        ensure!(variant.cases.len() == N, "unsupported FDK variant case set");
        self.take_blocks()
    }

    fn lift_option(&mut self, resolve: &Resolve, payload: &Type, tag: &str) -> Result<String> {
        let [none, some] = self.take_blocks()?;
        ensure!(none.code.is_empty(), "unexpected none payload");
        let (target, ty, assign) = match payload {
            Type::String if self.import.is_some() => (
                "replacement",
                "EmbeddedResult",
                format!(
                    "replacement = EmbeddedResult{{Text: {}, Handled: true}}",
                    some.value()?
                ),
            ),
            Type::String => (
                "filename",
                "*string",
                format!("text := string({})\nfilename = &text", some.value()?),
            ),
            Type::Id(id) if matches!(resolve.types[*id].kind, TypeDefKind::List(_)) => (
                "ranges",
                "[]TextRange",
                format!("ranges = {}", some.value()?),
            ),
            Type::Id(id) if resolve.types[*id].name.as_deref() == Some("settings") => {
                ("config", "settings", format!("config = {}", some.value()?))
            }
            _ => bail!("unsupported option payload {payload:?}"),
        };
        self.line(format!(
            "var {target} {ty}
             switch {} {{
             case 0:
             case 1:
                 {}
                 {assign}
             default: panic(\"invalid option discriminant\")
             }}",
            tag, some.code
        ));
        Ok(target.into())
    }

    fn lower_width(&mut self, width: &str) -> Result<Vec<String>> {
        let [none, some] = self.take_blocks()?;
        ensure!(
            none.values.len() == some.values.len(),
            "incompatible option arms"
        );
        let slots: Vec<_> = (0..some.values.len())
            .map(|i| format!("width{i}"))
            .collect();
        let names = slots.join(", ");
        self.line(format!(
            "var {names} uint32
             if payload := {}; payload != 0 {{
                 {}
                 {names} = {}
             }} else {{
                 {}
                 {names} = {}
             }}",
            width,
            some.code,
            some.values.join(", "),
            none.code,
            none.values.join(", ")
        ));
        Ok(slots)
    }

    fn lift_settings(&mut self, variant: &Variant, tag: &str) -> Result<String> {
        let arms = self.variant_blocks::<2>(variant)?;
        self.line(format!("var value settings\nswitch {tag} {{"));
        for (tag, (case, block)) in variant.cases.iter().zip(arms).enumerate() {
            self.line(format!("case {tag}:\n{}", block.code));
            let value = block.value()?;
            match case.name.as_str() {
                "inline" => self.line(format!("value.inline = {value}")),
                "registered" => self.line(format!("value.registered = &{value}")),
                name => bail!("unsupported settings case {name}"),
            }
        }
        self.line("default: panic(\"invalid settings discriminant\")\n}");
        Ok("value".into())
    }

    fn lower_update(&mut self, variant: &Variant, value: &str) -> Result<()> {
        let arms = self.variant_blocks::<3>(variant)?;
        self.line("switch {");
        for (case, block) in variant.cases.iter().zip(arms) {
            match case.name.as_str() {
                "unchanged" => self.line("default:"),
                "full" => self.line(format!(
                    "case {value}.Full != nil:\npayload := {value}.Full"
                )),
                "edits" => self.line(format!(
                    "case {value}.Edits != nil:\npayload := {value}.Edits"
                )),
                name => bail!("unsupported update case {name}"),
            }
            self.line(block.code);
        }
        self.line("}");
        Ok(())
    }
}

fn record_field(record: &str, field: &str) -> Result<&'static str> {
    match (record, field) {
        ("byte-range", "start") => Ok("Start"),
        ("byte-range", "end") => Ok("End"),
        ("edit", "span") => Ok("Range"),
        ("edit", "text") => Ok("Text"),
        ("request", "source") => Ok("Source"),
        ("request", "filename") => Ok("Filename"),
        ("request", "ranges") => Ok("Ranges"),
        _ => bail!("unsupported field {record}.{field}"),
    }
}

fn lift_record(name: &str, record: &Record, op: &[String]) -> Result<String> {
    let ty = match name {
        "byte-range" => "TextRange",
        "request" => "Request",
        _ => bail!("unsupported input record {name}"),
    };
    let mut fields = Vec::new();
    for (field, value) in record.fields.iter().zip(op) {
        if name == "request" && field.name == "config" {
            fields.push(format!("InlineConfig: {value}.inline"));
            fields.push(format!("RegisteredConfig: {value}.registered"));
        } else {
            let member = record_field(name, &field.name)?;
            fields.push(format!("{member}: {value}"));
        }
    }
    Ok(format!("{ty}{{{}}}", fields.join(", ")))
}
