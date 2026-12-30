// What the hand-written pages quote from the sources, by name instead of by copy.
//
// `pages.mjs` writes each entry into docs/.vitepress/excerpts/ when the site is built, and a
// page includes it:
//
//   <<< @/.vitepress/excerpts/error.blood             a declaration, as it is written
//   <!--@include: @/.vitepress/excerpts/config.md-->  a table of a structure's fields
//
// A declaration that is renamed or removed fails the build here, with its name, instead of
// leaving a page that describes code that is gone.
import { declaration, serviceExcerpt, structFields } from './lib/blood.mjs'
import { read, runtimeSources } from './lib/repo.mjs'

/**
 * A structure that stands for a string enum, the constants declared after it, and the traits
 * the generator writes out for it under them.
 */
function enumSource(text, name) {
  const lines = text.split('\n')
  const head = declaration(text, 'struct', name)
  const at = lines.findIndex((line) => line.startsWith(`pub struct ${name} {`))
  let i = at
  while (i < lines.length && lines[i] !== '}') i++
  const constants = []
  let j = i + 1
  for (; j < lines.length; j++) {
    if (lines[j].startsWith(`pub const ${name}.`)) constants.push(lines[j])
    else if (lines[j].trim() !== '' || constants.length > 0) break
  }
  if (constants.length === 0) throw new Error(`no constants after struct ${name}`)
  const impls = []
  for (;;) {
    while (j < lines.length && lines[j].trim() === '') j++
    if (j >= lines.length || !/^impl \S+ for /.test(lines[j]) || !lines[j].endsWith(` for ${name} {`)) break
    const start = j
    while (j < lines.length && lines[j] !== '}') j++
    if (j >= lines.length) throw new Error(`the impl at line ${start + 1} for ${name} does not end`)
    impls.push('', ...lines.slice(start, j + 1))
    j++
  }
  if (impls.length === 0) throw new Error(`no impl written out after the constants of ${name}`)
  return [head, '', ...constants, ...impls].join('\n')
}

const decl = (file, kind, name, options) => () => declaration(read(file), kind, name, options)

/** The `impl` of `trait` for `name`, as it is written in `text`. */
function implSource(text, trait, name) {
  const lines = text.split('\n')
  const at = lines.indexOf(`impl ${trait} for ${name} {`)
  if (at < 0) throw new Error(`no impl ${trait} for ${name} in the file`)
  let end = at
  while (end < lines.length && lines[end] !== '}') end++
  if (end >= lines.length) throw new Error(`the impl ${trait} for ${name} does not end`)
  return lines.slice(at, end + 1).join('\n')
}

const impl = (file, trait, name) => () => implSource(read(file), trait, name)
/** A trait with its documentation, without the `@deriver(...)` attribute that lists what the deriver uses. */
function traitSource(text, name) {
  const out = []
  let inAttribute = false
  for (const line of declaration(text, 'trait', name).split('\n')) {
    if (inAttribute) {
      if (line === ')') inAttribute = false
      continue
    }
    if (line.startsWith('@deriver(')) {
      inAttribute = !line.endsWith(')')
      continue
    }
    out.push(line)
  }
  return out.join('\n')
}
const trait = (file, name) => () => traitSource(read(file), name)
/**
 * The implementation of a client the generator wrote out: `fn {T}.api()`, and the layer
 * `{T}.Live` with its first `count` operations.
 */
function writtenOutSource(text, name, count) {
  const lines = text.split('\n')
  const api = declaration(text, 'fn', `${name}.api`)
  const at = lines.findIndex((line) => line.startsWith(`pub layer ${name}.Live:`))
  if (at < 0) throw new Error(`no layer ${name}.Live written out in the file`)
  let start = at
  while (lines[start - 1] !== undefined && lines[start - 1].startsWith('///')) start--
  let end = at
  while (end < lines.length - 1 && lines[end] !== '}') end++
  const operations = lines.slice(at + 1, end).filter((line) => /^ {4}fn /.test(line)).length
  if (operations <= count) throw new Error(`layer ${name}.Live has only ${operations} operations`)
  const out = lines.slice(start, at + 1)
  let seen = 0
  for (let i = at + 1; i < end && seen < count; i++) {
    out.push(lines[i])
    if (lines[i] === '    }') seen++
  }
  out.push('', `    // ... and ${operations - count} more operations`, '}')
  return `${api}\n\n${out.join('\n')}`
}
const writtenOutLayer = (file, name, count) => () => writtenOutSource(read(file), name, count)

/**
 * The head of a generated `endpoint_rules.blood`: everything up to where the rules begin, and
 * then how much was left out. The rules of the smallest service are a few thousand
 * characters on three lines.
 */
function rulesSource(text) {
  const lines = text.split('\n')
  const at = lines.indexOf('"rules":[')
  const end = lines.findIndex((line, i) => i > at && line.endsWith('"#'))
  if (at < 0 || end < 0 || lines[end + 1] !== '}') throw new Error('the file is not laid out as a generated rule set is')
  const left = Buffer.byteLength(lines.slice(at + 1, end + 1).join('\n'))
  return [...lines.slice(0, at + 1), `... ${(left / 1024).toFixed(1)} KB of rules: conditions, and the endpoint or the error each set of them leads to ...`, ']}"#', '}'].join('\n')
}
const rulesHead = (file) => () => rulesSource(read(file))

/**
 * A generated `errors.blood`, shortened: its first `constants` constants, the enum
 * `Modeled` whole, and `of` with the arms of its first `arms` errors. What is left out is said
 * in a comment.
 */
function errorsSource(text, constants, arms) {
  const lines = text.trimEnd().split('\n')
  const enumAt = lines.findIndex((line) => line.startsWith('pub enum Modeled {'))
  const ofAt = lines.findIndex((line) => line.startsWith('pub fn of(e: aws.Error) -> Modeled {'))
  if (enumAt < 0 || ofAt < enumAt) throw new Error('the file has no `pub enum Modeled` followed by `pub fn of`')
  // The documentation above a declaration belongs to it.
  const withDoc = (at) => {
    let start = at
    while (start > 0 && lines[start - 1].startsWith('///')) start--
    return start
  }
  const enumStart = withDoc(enumAt)
  const ofStart = withDoc(ofAt)
  const all = lines.slice(0, enumStart).filter((line) => line.startsWith('pub const ')).length
  if (all <= constants) throw new Error(`the file has only ${all} constants`)
  const out = []
  let seen = 0
  for (let i = 0; i < enumStart && seen < constants; i++) {
    out.push(lines[i])
    if (lines[i].startsWith('pub const ')) seen++
  }
  out.push('', `// ... and ${all - constants} more constants`, '')
  out.push(...lines.slice(enumStart, ofStart))
  const matchAt = lines.findIndex((line, i) => i > ofAt && line === '    match e.code {')
  const lastAt = lines.findIndex((line, i) => i > matchAt && line === '        _ => .Unknown,')
  if (matchAt < 0 || lastAt < 0) throw new Error('`of` is not laid out as the generator writes it')
  // An arm is one line, or a block that ends with `},` at the depth of the arms.
  const ends = []
  for (let i = matchAt + 1; i < lastAt; i++) {
    if (lines[i] === '        },' || /^ {8}"[^"]*" => \.\w+\(.*\),$/.test(lines[i])) ends.push(i)
  }
  if (ends.length <= arms) throw new Error(`\`of\` tells only ${ends.length} errors`)
  out.push(...lines.slice(ofStart, ends[arms - 1] + 1))
  out.push(`        // ... and ${ends.length - arms} more errors`, ...lines.slice(lastAt))
  return out.join('\n')
}
const errorsHead = (file, constants, arms) => () => errorsSource(read(file), constants, arms)
const service = (file, fns) => () => serviceExcerpt(read(file), fns)
const stringEnum = (file, name) => () => enumSource(read(file), name)
const comment = (text) => () => `// ${text}`

/** One test of a test file, whole: the exchange a page describes, as the test pins it down. */
function testSource(text, name) {
  const lines = text.split('\n')
  const at = lines.indexOf(`test "${name}" {`)
  if (at < 0) throw new Error(`no test "${name}" in the file`)
  let end = at
  while (end < lines.length - 1 && lines[end] !== '}') end++
  return lines.slice(at, end + 1).join('\n')
}
const test = (file, name) => () => `// ${file}\n\n${testSource(read(file), name)}`

/**
 * The head of a function without its comment and its body: what a caller writes against. The
 * head ends with the line that opens the body.
 */
function signatureSource(text, name) {
  const lines = declaration(text, 'fn', name, { doc: false }).split('\n')
  const end = lines.findIndex((line) => /\{\s*$/.test(line))
  if (end < 0) throw new Error(`the head of fn ${name} does not end`)
  return lines
    .slice(0, end + 1)
    .join('\n')
    .replace(/\s*\{\s*$/, '')
}
const signatures = (file, names) => () => [`// ${file}`, ...names.map((name) => signatureSource(read(file), name))].join('\n')

/** The heads of layers, each on its line: the name, what it takes, what it gives, needs and fails. */
function layerHeadSource(text, name) {
  const head = declaration(text, 'layer', name, { doc: false }).split('\n')[0]
  if (!/\{\s*$/.test(head)) throw new Error(`the head of layer ${name} is not one line`)
  return head.replace(/\s*\{\s*$/, '')
}
const layerHeads = (file, names) => () => [`// ${file}`, ...names.map((name) => layerHeadSource(read(file), name))].join('\n')

/** `name -> parts`: the parts are joined by a blank line. */
export const SOURCES = {
  // The landing page: what a generated package says, and nothing more.
  'declarations.blood': [
    decl('aws/scheduler/types.blood', 'struct', 'GetScheduleInput'),
    service('aws/scheduler/service.blood', ['get_schedule']),
  ],

  // The runtime, where a guide page explains a declaration.
  'api.blood': [decl('aws/call.blood', 'struct', 'Api')],
  'request.blood': [decl('aws/call.blood', 'struct', 'Request')],
  'call.blood': [decl('aws/call.blood', 'service', 'Call')],
  'call-live.blood': [decl('aws/call.blood', 'layer', 'Call.Live')],
  'call-retry.blood': [decl('aws/retry.blood', 'layer', 'Call.Retry')],
  'call-logged.blood': [decl('aws/call.blood', 'layer', 'Call.Logged')],
  'retry-policy.blood': [decl('aws/retry.blood', 'struct', 'RetryPolicy')],
  // The retry strategies of the SDKs and the simple one: the three layers, the structure they
  // take, and tests that pin them down. The page says in its own words what the layers' comments say.
  'call-retry-sdk.blood': [
    decl('aws/retry.blood', 'layer', 'Call.Retry', { doc: false }),
    decl('aws/retry.blood', 'layer', 'Call.Retry.Adaptive', { doc: false }),
    decl('aws/retry.blood', 'layer', 'Call.Retry.Simple', { doc: false }),
  ],
  'retry-strategy.blood': [
    decl('aws/retry.blood', 'const', 'RETRY_COST'),
    decl('aws/retry.blood', 'const', 'RETRY_COST_TRANSPORT'),
    decl('aws/retry.blood', 'const', 'RETRY_PAYBACK'),
    decl('aws/retry.blood', 'fn', 'RetryPolicy.backoff_ms'),
    decl('aws/retry.blood', 'fn', 'RetryPolicy.pause_ms'),
    decl('aws/retry.blood', 'fn', 'RetryPolicy.simple_delay_ms'),
  ],
  'test-retry-late.blood': [
    comment('examples/s3_tests.blood'),
    decl('examples/s3_tests.blood', 'layer', 'Late'),
    () => testSource(read('examples/s3_tests.blood'), 'an error S3 sends after answering 200 is sent again by a retry layer'),
  ],
  'test-retry-adaptive.blood': [test('aws/retry_tests.blood', 'Call.Retry.Adaptive makes tries wait once a service throttles')],
  // The pages and the waiters.
  'pages.blood': [decl('aws/pages.blood', 'struct', 'Pages'), decl('aws/pages.blood', 'fn', 'Pages.new')],
  'pages-example.blood': [comment('examples/list.blood'), decl('examples/list.blood', 'fn', 'queue_urls'), decl('examples/list.blood', 'fn', 'table_names')],
  'test-pages-s3.blood': [test('codegen/generated_pages_tests.blood', 'S3 list_objects_v2 pages follow the continuation token until IsTruncated is false')],
  'test-pages-again.blood': [test('aws/waiter_tests.blood', 'a page that fails can be asked for again, and the pages can be left early')],
  'wait-options.blood': [decl('aws/waiter.blood', 'struct', 'WaitOptions')],
  'waiter.blood': [
    decl('aws/waiter.blood', 'enum', 'WaitState'),
    decl('aws/waiter.blood', 'enum', 'Comparator'),
    decl('aws/waiter.blood', 'enum', 'Matcher'),
    decl('aws/waiter.blood', 'struct', 'Acceptor'),
    decl('aws/waiter.blood', 'struct', 'Waiter'),
  ],
  'test-waiter.blood': [test('codegen/generated_pages_tests.blood', 'the DynamoDB waiter table_exists asks until the table is active')],
  'test-waiter-ends.blood': [test('codegen/generated_pages_tests.blood', 'the DynamoDB waiter table_exists fails with an error it has no acceptor for, and when its time is up')],
  'generated-pages.blood': [
    comment('aws/dynamodb/pages.blood'),
    decl('aws/dynamodb/pages.blood', 'fn', 'list_tables'),
    decl('aws/dynamodb/pages.blood', 'fn', 'scan'),
  ],
  'generated-waiters.blood': [
    comment('aws/dynamodb/waiters.blood'),
    decl('aws/dynamodb/waiters.blood', 'fn', 'answer_of_describe_table'),
    decl('aws/dynamodb/waiters.blood', 'fn', 'table_exists'),
  ],
  'config.blood': [decl('aws/config.blood', 'struct', 'Config'), decl('aws/config.blood', 'fn', 'Config.from_env')],
  // Where a call goes: the endpoint of an account, and endpoint discovery.
  'account-mode.blood': [decl('aws/config.blood', 'enum', 'AccountIdEndpointMode')],
  'test-account-endpoint.blood': [
    comment('codegen/generated_endpoint_tests.blood'),
    decl('codegen/generated_endpoint_tests.blood', 'layer', 'OwnedNetFake'),
    decl('codegen/generated_endpoint_tests.blood', 'fn', 'dynamodb_owned'),
    () => testSource(read('codegen/generated_endpoint_tests.blood'), 'DynamoDB goes to the endpoint of the account its credentials name, as the mode says'),
  ],
  'call-discovery.blood': [decl('aws/discovery.blood', 'layer', 'Call.Discovery', { doc: false })],
  'test-discovery.blood': [
    comment('aws/discovery_tests.blood'),
    decl('aws/discovery_tests.blood', 'service', 'Cells'),
    decl('aws/discovery_tests.blood', 'fn', 'cell'),
    decl('aws/discovery_tests.blood', 'fn', 'said'),
    decl('aws/discovery_tests.blood', 'fn', 'cells_sent'),
    () => testSource(read('aws/discovery_tests.blood'), 'a call with a discovered endpoint asks where it goes, goes there, and asks again when the answer is too old'),
  ],
  'credentials.blood': [
    decl('aws/credentials.blood', 'struct', 'Credentials'),
    decl('aws/credentials.blood', 'service', 'CredentialsProvider'),
    decl('aws/credentials.blood', 'layer', 'CredentialsProvider.Static'),
  ],
  'error.blood': [decl('aws/error.blood', 'enum', 'ErrorKind'), decl('aws/error.blood', 'struct', 'Error')],
  'error-functions.blood': [decl('aws/error.blood', 'fn', 'Error.describe'), decl('aws/error.blood', 'fn', 'Error.is'), decl('aws/error.blood', 'fn', 'Error.failed_as')],
  'http.blood': [
    decl('aws/http.blood', 'struct', 'Header'),
    decl('aws/http.blood', 'struct', 'HttpRequest'),
    decl('aws/http.blood', 'struct', 'HttpResponse'),
  ],
  'transport.blood': [decl('aws/http.blood', 'service', 'Transport'), decl('aws/sigv4.blood', 'service', 'Signer')],
  // A request body that is written piece by piece.
  'upload-options.blood': [decl('aws/upload.blood', 'struct', 'BodyOptions')],
  'upload-example.blood': [comment('examples/s3.blood'), decl('examples/s3.blood', 'fn', 'write_as_it_comes')],
  // What a fake is sent of an upload, as the runtime's own tests pin it down.
  'test-upload-whole.blood': [
    comment('aws/upload_tests.blood'),
    decl('aws/upload_tests.blood', 'fn', 'store'),
    () => testSource(read('aws/upload_tests.blood'), 'a transport that takes a body whole is sent the pieces at the end, in one request'),
  ],
  'test-upload-pieces.blood': [comment('aws/upload_tests.blood'), decl('aws/upload_tests.blood', 'layer', 'Taker')],
  // The key pair and the custom policy of a signed URL or signed cookies of Amazon CloudFront.
  'cloudfront-keypair.blood': [decl('aws/cloudfront_signer.blood', 'service', 'KeyPair'), decl('aws/cloudfront_signer.blood', 'enum', 'Hash')],
  'cloudfront-policy.blood': [decl('aws/cloudfront_signer.blood', 'struct', 'Policy')],
  // A call that goes both ways: the handle with its documentation, and what the runtime's tests
  // of a client declared for them pin down of it.
  'duplex.blood': [decl('aws/duplex.blood', 'struct', 'Duplex')],
  'event-input.blood': [decl('aws/duplex.blood', 'trait', 'EventInput')],
  'test-duplex-client.blood': [
    comment('aws/client_duplex_tests.blood'),
    decl('aws/client_duplex_tests.blood', 'service', 'DxRestDemo'),
    () => testSource(read('aws/client_duplex_tests.blood'), 'a derived client begins a call that goes both ways, and sends its events'),
  ],
  'test-duplex-fake.blood': [
    comment('aws/client_duplex_tests.blood'),
    decl('aws/client_duplex_tests.blood', 'layer', 'DxFake'),
    () => testSource(read('aws/client_duplex_tests.blood'), 'a fake of a derived client answers a call that goes both ways'),
  ],
  // An awsJson operation that asks for its events over HTTP/2.
  'test-http2-op.blood': [comment('aws/client_duplex_tests.blood'), decl('aws/client_duplex_tests.blood', 'service', 'DxJsonDemo')],
  'boxed.blood': [decl('aws/boxed.blood', 'struct', 'Boxed')],
  'client-deriver.blood': [decl('aws/client.blood', 'trait', 'api'), decl('aws/client.blood', 'trait', 'op'), decl('aws/client.blood', 'trait', 'Client')],
  'crt-options.blood': [decl('aws/crt/crt.blood', 'struct', 'Options'), decl('aws/crt/crt.blood', 'fn', 'Options.from_env')],
  'crt-layers.blood': [decl('aws/crt/crt.blood', 'layer', 'Live'), decl('aws/crt/crt.blood', 'layer', 'Live.WithProvider')],
  'crt-native.blood': [decl('aws/crt/crt.blood', 'service', 'Native')],

  // A generated package, file by file.
  'generated-json.blood': [decl('aws/sqs/types.blood', 'struct', 'ListQueuesRequest')],
  'generated-rest.blood': [decl('aws/scheduler/types.blood', 'struct', 'GetScheduleInput')],
  'generated-xml.blood': [decl('aws/s3/types.blood', 'struct', 'Tag')],
  // A union is an `enum`. The derivers take no enum whose variants carry values, so the generator
  // writes the `impl`s out after it: `generated-union-impls.blood` shows them for the same union.
  'generated-union.blood': [decl('aws/s3/types.blood', 'enum', 'AnalyticsFilter')],
  'generated-union-impls.blood': [
    impl('aws/s3/types.blood', 'std.Default', 'AnalyticsFilter'),
    impl('aws/s3/types.blood', 'aws.Xml', 'AnalyticsFilter'),
  ],
  'generated-enum.blood': [stringEnum('aws/dynamodb/enums.blood', 'BillingMode')],
  'generated-rest-enum.blood': [stringEnum('aws/scheduler/enums.blood', 'ScheduleState')],
  'generated-service-json.blood': [comment('aws/sqs/service.blood'), service('aws/sqs/service.blood', ['send_message'])],
  'generated-service-rest.blood': [comment('aws/scheduler/service.blood'), service('aws/scheduler/service.blood', ['create_schedule_group'])],
  'generated-service-xml.blood': [comment('aws/s3/service.blood'), service('aws/s3/service.blood', ['put_object', 'delete_objects'])],
  'generated-service-stream.blood': [comment('aws/s3/service.blood'), service('aws/s3/service.blood', ['get_object', 'get_object_stream'])],
  'generated-service-upload.blood': [
    comment('aws/s3/service.blood'),
    service('aws/s3/service.blood', ['put_object', 'put_object_upload', 'write_get_object_response_upload']),
  ],
  'generated-service-events.blood': [comment('aws/bedrockruntime/service.blood'), service('aws/bedrockruntime/service.blood', ['converse_stream'])],
  'generated-service-duplex.blood': [
    comment('aws/bedrockruntime/service.blood'),
    service('aws/bedrockruntime/service.blood', ['invoke_model_with_bidirectional_stream']),
  ],
  'generated-event-input.blood': [
    decl('aws/bedrockruntime/types.blood', 'enum', 'InvokeModelWithBidirectionalStreamInput'),
    impl('aws/bedrockruntime/types.blood', 'aws.EventInput', 'InvokeModelWithBidirectionalStreamInput'),
  ],
  'generated-event-union.blood': [
    decl('aws/lambda/types.blood', 'enum', 'InvokeWithResponseStreamResponseEvent'),
    impl('aws/lambda/types.blood', 'aws.EventUnion', 'InvokeWithResponseStreamResponseEvent'),
  ],
  'generated-event-errors.blood': [impl('aws/bedrockruntime/types.blood', 'aws.EventUnion', 'ResponseStream')],
  'generated-token-json.blood': [comment('aws/dynamodb/service.blood'), service('aws/dynamodb/service.blood', ['transact_write_items'])],
  'generated-token-rest.blood': [decl('aws/scheduler/types.blood', 'struct', 'CreateScheduleGroupInput')],
  'generated-query.blood': [decl('aws/sns/types.blood', 'struct', 'Tag'), decl('aws/sts/types.blood', 'struct', 'GetCallerIdentityResponse')],
  'generated-service-query.blood': [comment('aws/sts/service.blood'), service('aws/sts/service.blood', ['get_caller_identity'])],
  'generated-cbor.blood': [decl('aws/eventbridgev2/types.blood', 'struct', 'DescribeEventBusRequest'), stringEnum('aws/eventbridgev2/enums.blood', 'BusState')],
  'generated-service-cbor.blood': [comment('aws/eventbridgev2/service.blood'), service('aws/eventbridgev2/service.blood', ['create_event_bus'])],
  'generated-package.blood': [() => read('aws/sqs/package.blood').trimEnd()],
  'generated-errors.blood': [errorsHead('aws/scheduler/errors.blood', 2, 2)],
  'generated-endpoint-rules.blood': [rulesHead('aws/sqs/endpoint_rules.blood')],
  // The protocols page: one exchange of each protocol, as the generator's tests assert it.
  'wire-json.blood': [test('codegen/generated_tests.blood', 'SQS send_message sends the request as awsJson1.0 and decodes the result')],
  'wire-rest-json.blood': [test('codegen/generated_rest_tests.blood', 'Scheduler create_schedule puts the name in the path and the rest in a JSON body')],
  'wire-rest-xml.blood': [test('codegen/generated_s3_tests.blood', 'S3 delete_objects sends an XML document with its checksum, and reads what went wrong')],
  'wire-query.blood': [test('codegen/generated_query_tests.blood', 'STS get_caller_identity has an input without members, and a failure has a code')],
  'wire-ec2.blood': [test('codegen/generated_query_tests.blood', 'EC2 says what went wrong in a document of its own')],
  'wire-cbor.blood': [test('codegen/generated_cbor_tests.blood', 'EventBridgeV2 create_event_bus posts a CBOR map to the path of its operation')],
  'rest-derivers.blood': [trait('aws/rest.blood', 'RestInput'), trait('aws/rest.blood', 'RestOutput')],
  'xml-deriver.blood': [trait('aws/xml_value.blood', 'Xml')],
  'http-value-deriver.blood': [trait('aws/http_value.blood', 'HttpValue')],
  'crt-package.blood': [() => read('aws/crt/package.blood').trimEnd()],
  'runtime-package.blood': [() => read('aws/package.blood').trimEnd()],
  'written-out.blood': [comment('aws/ec2/service.blood'), writtenOutLayer('aws/ec2/service.blood', 'Ec2', 2)],
  'query-deriver.blood': [trait('aws/query.blood', 'Query')],
  'cbor-deriver.blood': [trait('aws/cbor.blood', 'Cbor')],
  'examples-package.blood': [() => read('examples/package.blood').trimEnd()],
  'workspace.blood': [() => read('workspace.blood').trimEnd()],
  'say.blood': [decl('examples/examples.blood', 'fn', 'say')],
  'examples-helpers.blood': [
    decl('examples/examples.blood', 'fn', 'say'),
    decl('examples/examples.blood', 'fn', 'finish'),
    decl('examples/examples.blood', 'fn', 'unexpected'),
  ],

  // Where a call goes: an operation that hands the endpoint rules a member of its input, and
  // the function the generator wrote for it.
  'endpoint-params.blood': [
    service('aws/dynamodb/service.blood', ['create_table']),
    decl('aws/dynamodb/endpoint_rules.blood', 'fn', 'create_table'),
  ],
  'config-target.blood': [decl('aws/call.blood', 'struct', 'Target')],

  // Checksums and presigned URLs.
  'checksums.blood': [decl('aws/config.blood', 'enum', 'Checksums')],
  'test-checksum-put.blood': [test('codegen/generated_checksum_tests.blood', 'S3 put_object and upload_part carry a CRC32 of the body, and the algorithm the caller names instead')],
  'test-checksum-required.blood': [test('codegen/generated_checksum_tests.blood', 'S3 operations that have to carry a checksum are given a CRC32 whatever the settings say, unless the caller names an algorithm')],
  'test-checksum-get.blood': [
    comment('codegen/generated_checksum_tests.blood'),
    decl('codegen/generated_checksum_tests.blood', 'fn', 's3_got'),
    decl('codegen/generated_checksum_tests.blood', 'fn', 's3_got_streamed'),
    decl('codegen/generated_checksum_tests.blood', 'fn', 'stated_as'),
    () => testSource(read('codegen/generated_checksum_tests.blood'), 'S3 get_object asks for the checksum of the object and checks the body against it, whole or as it arrives'),
  ],
  'test-checksum-mismatch.blood': [test('aws/checksum_call_tests.blood', 'the failure of a checksum says what was found, and which request it was')],
  'presigned.blood': [decl('aws/sigv4.blood', 'struct', 'Presigned')],
  'presign-example.blood': [comment('examples/s3.blood'), decl('examples/s3.blood', 'fn', 'read_by_url')],
  'test-presign-s3.blood': [test('codegen/generated_checksum_tests.blood', 'the generated S3 client presigns get, put, upload part, head and delete, and sends nothing')],
  'test-presign-by-hand.blood': [test('aws/presign_tests.blood', 'a call is presigned for where it would be sent, and nothing is sent')],
  'generated-presign.blood': [comment('aws/s3/presign.blood'), decl('aws/s3/presign.blood', 'fn', 'get_object')],
  // What 1.3.0 adds: the form of an upload from a browser.
  'presigned-post.blood': [decl('aws/post.blood', 'enum', 'PostCondition'), decl('aws/post.blood', 'struct', 'PresignedPost')],
  'generated-presign-post.blood': [decl('aws/s3/presign.blood', 'fn', 'post_object')],
  'test-presign-post.blood': [test('codegen/generated_post_tests.blood', 'the generated S3 client presigns the form of an upload from a browser, and sends nothing')],

  // What 0.6.0 adds: a checksum behind a streamed upload, S3 Express sessions, SigV4A, the
  // endpoint settings of Amazon S3, the copies that presign themselves and bearer tokens that
  // are asked for.
  'test-trailer.blood': [
    comment('aws/checksum_call_tests.blood'),
    decl('aws/checksum_call_tests.blood', 'const', 'HELLO_WORLD_CHUNKS'),
    () => testSource(read('aws/checksum_call_tests.blood'), 'a body that is written piece by piece ends with its checksum, in the chunks and with the headers the AWS SDKs send'),
  ],
  'test-s3express.blood': [
    comment('codegen/generated_s3express_tests.blood'),
    decl('codegen/generated_s3express_tests.blood', 'const', 'EXPRESS_BUCKET'),
    decl('codegen/generated_s3express_tests.blood', 'const', 'EXPRESS_HOST'),
    () => testSource(read('codegen/generated_s3express_tests.blood'), 'the first call to a directory bucket asks for a session and is signed with it, and the next call asks nothing'),
  ],
  'test-s3express-presign.blood': [test('codegen/generated_s3express_tests.blood', 'a URL for a directory bucket is presigned with a session, whose token it carries')],
  'test-sigv4a.blood': [test('aws/rules_tests.blood', 'a signer without Signature Version 4A fails such a call as NoSigV4A, and the pure-Blood signer is one')],
  'test-s3-accelerate.blood': [test('codegen/generated_endpoint_tests.blood', 'S3 Transfer Acceleration is the endpoint of the bucket, and is refused where it cannot be')],
  'test-s3-addressing.blood': [test('codegen/generated_endpoint_tests.blood', 'the addressing style says whether an S3 bucket is in the host name or in the path')],
  's3-settings.blood': [decl('aws/config.blood', 'enum', 'S3AddressingStyle'), decl('aws/config.blood', 'enum', 'RegionalEndpoints')],
  'presigned-copy.blood': [decl('aws/copy.blood', 'struct', 'PresignedCopy', { doc: false })],
  'test-presigned-copy.blood': [test('aws/presign_tests.blood', 'a copy from another region in Amazon RDS keeps the source region to the client')],
  'test-bearer-provider.blood': [
    comment('aws/auth_tests.blood'),
    decl('aws/auth_tests.blood', 'layer', 'Turning'),
    () => testSource(read('aws/auth_tests.blood'), 'Call.Bearer.WithProvider asks for the token at each call'),
  ],
  'token-provider.blood': [
    decl('aws/credentials.blood', 'service', 'TokenProvider'),
    decl('aws/credentials.blood', 'layer', 'TokenProvider.Static'),
  ],

  // Telemetry, new in 1.4.0: the service and its layers in `aws`, and the two packages that
  // write it on Blood's `otel` and `metrics`, which are members of the workspace telemetry/.
  'telemetry-service.blood': [decl('aws/telemetry.blood', 'service', 'Telemetry', { doc: false })],
  'telemetry-layers.blood': [layerHeads('aws/telemetry.blood', ['Call.Observed', 'Call.Observed.Attempts', 'Call.Traced'])],
  'trace-parent.blood': [
    decl('aws/telemetry.blood', 'struct', 'TraceParent', { doc: false }),
    decl('aws/telemetry.blood', 'enum', 'XRaySampling', { doc: false }),
    signatures('aws/telemetry.blood', ['TraceParent.from_xray', 'TraceParent.from_headers', 'TraceParent.apply', 'TraceParent.xray_header']),
  ],
  'telemetry-otel.blood': [
    decl('telemetry/otel/otel.blood', 'struct', 'Options'),
    layerHeads('telemetry/otel/otel.blood', ['Tracing']),
  ],
  'telemetry-metrics.blood': [
    decl('telemetry/metrics/metrics.blood', 'struct', 'Instruments', { doc: false }),
    signatures('telemetry/metrics/metrics.blood', ['Instruments.register', 'Instruments.close']),
    layerHeads('telemetry/metrics/metrics.blood', ['Recorded']),
  ],
  'test-telemetry-otel.blood': [test('telemetry/otel/otel_tests.blood', 'a call that succeeds at its second try is one CLIENT span, named and described as the conventions say')],
  'lambda-trace-parent.blood': [signatures('aws/lambda_runtime/runtime.blood', ['Context.trace_parent'])],

  // The Lambda runtime, `aws.lambda_runtime`: its service, its functions and layers, what a
  // handler is given, the events, and the manifest of a function.
  'lambda-service.blood': [decl('aws/lambda_runtime/runtime.blood', 'service', 'RuntimeApi')],
  'lambda-functions.blood': [signatures('aws/lambda_runtime/runtime.blood', ['run', 'run_raw', 'start', 'endpoint', 'Context.remaining', 'Context.trace_parent', 'Failure.of', 'Function.from_env', 'Invocation.of'])],
  'lambda-after.blood': [
    signatures('aws/lambda_runtime/internal_extension.blood', ['run_then', 'run_raw_then']),
    layerHeads('aws/lambda_runtime/internal_extension.blood', ['RuntimeApi.WithExtension']),
  ],
  'lambda-telemetry-protocol.blood': [decl('aws/lambda_runtime/telemetry_tcp.blood', 'enum', 'TelemetryProtocol')],
  'lambda-layers.blood': [
    layerHeads('aws/lambda_runtime/live.blood', ['RuntimeApi.Live', 'RuntimeApi.Live.Bounded', 'RuntimeApi.Graceful', 'RuntimeApi.Graceful.With']),
    layerHeads('aws/lambda_runtime/scripted.blood', ['RuntimeApi.Scripted']),
  ],
  'lambda-options.blood': [decl('aws/lambda_runtime/live.blood', 'struct', 'LiveOptions')],
  'lambda-failure.blood': [decl('aws/lambda_runtime/runtime.blood', 'struct', 'Failure')],
  'lambda-scripted.blood': [
    decl('aws/lambda_runtime/runtime.blood', 'struct', 'Invocation'),
    decl('aws/lambda_runtime/scripted.blood', 'struct', 'Told'),
    decl('aws/lambda_runtime/scripted.blood', 'service', 'Recorded'),
  ],
  'lambda-codes.blood': [
    decl('aws/lambda_runtime/error_codes.blood', 'const', 'INVALID_EVENT'),
    decl('aws/lambda_runtime/error_codes.blood', 'const', 'NO_RUNTIME_API'),
    decl('aws/lambda_runtime/error_codes.blood', 'const', 'RUNTIME_API_REFUSED'),
    decl('aws/lambda_runtime/error_codes.blood', 'const', 'RUNTIME_API_TIMEOUT'),
  ],
  'lambda-events-http.blood': [
    decl('aws/lambda_runtime/events.blood', 'struct', 'ApiGatewayV2HttpRequest'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'HttpRequestContext'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'HttpDescription'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'ApiGatewayV2HttpResponse'),
  ],
  'lambda-events-sqs.blood': [
    decl('aws/lambda_runtime/events.blood', 'struct', 'SqsEvent'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'SqsMessage'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'SqsMessageAttribute'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'SqsBatchResponse'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'BatchItemFailure'),
  ],
  'lambda-events-s3.blood': [
    decl('aws/lambda_runtime/events.blood', 'struct', 'S3Event'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'S3Record'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'S3Entity'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'S3Bucket'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'S3Object'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'S3Identity'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'S3RequestParameters'),
  ],
  'lambda-events-eventbridge.blood': [decl('aws/lambda_runtime/events.blood', 'struct', 'EventBridgeEvent')],
  // New in 1.4.0: response streaming, and the events of six more sources.
  'lambda-streaming.blood': [
    signatures('aws/lambda_runtime/streaming.blood', [
      'run_streaming',
      'run_streaming_raw',
      'ResponseStream.set_content_type',
      'ResponseStream.set_http_head',
      'ResponseStream.write',
      'ResponseStream.write_text',
      'ResponseStream.written',
    ]),
    decl('aws/lambda_runtime/streaming.blood', 'struct', 'StreamedHttpHead'),
  ],
  'lambda-events-rest.blood': [
    decl('aws/lambda_runtime/events.blood', 'struct', 'ApiGatewayProxyRequest'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'ApiGatewayProxyRequestContext'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'ApiGatewayIdentity'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'ApiGatewayProxyResponse'),
  ],
  'lambda-events-alb.blood': [
    decl('aws/lambda_runtime/events.blood', 'struct', 'AlbTargetGroupRequest'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'AlbRequestContext'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'AlbTargetGroup'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'AlbTargetGroupResponse'),
  ],
  'lambda-events-sns.blood': [
    decl('aws/lambda_runtime/events.blood', 'struct', 'SnsEvent'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'SnsRecord'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'SnsMessage'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'SnsMessageAttribute'),
  ],
  'lambda-events-dynamodb.blood': [
    decl('aws/lambda_runtime/events.blood', 'struct', 'DynamoDbEvent'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'DynamoDbRecord'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'DynamoDbStreamRecord'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'DynamoDbIdentity'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'DynamoDbBatchResponse'),
  ],
  'lambda-events-kinesis.blood': [
    decl('aws/lambda_runtime/events.blood', 'struct', 'KinesisEvent'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'KinesisEventWithData'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'KinesisEventRecord'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'KinesisRecord'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'KinesisBatchResponse'),
  ],
  'lambda-events-s3-batch.blood': [
    decl('aws/lambda_runtime/events.blood', 'struct', 'S3BatchJobEvent'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'S3BatchJob'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'S3BatchJobTask'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'S3BatchJobResponse'),
    decl('aws/lambda_runtime/events.blood', 'struct', 'S3BatchJobResult'),
  ],
  'lambda-function-package.blood': [() => read('examples/lambda_function/package.blood').trimEnd()],
  // New in 1.5.0: the Extensions API, and the events of seven more sources.
  'lambda-extension-service.blood': [decl('aws/lambda_runtime/extension.blood', 'service', 'ExtensionsApi')],
  'lambda-extension-functions.blood': [
    signatures('aws/lambda_runtime/extension.blood', [
      'start_extension',
      'run_extension',
      'extension_name',
      'ExtensionEvent.is_invoke',
      'ExtensionEvent.is_shutdown',
      'ExtensionEvent.remaining',
      'ExtensionEvent.trace_parent',
      'ExtensionEvent.invoke',
      'ExtensionEvent.shutdown',
    ]),
  ],
  'lambda-extension-layers.blood': [
    layerHeads('aws/lambda_runtime/extension_live.blood', ['ExtensionsApi.Live']),
    layerHeads('aws/lambda_runtime/extension.blood', ['ExtensionsApi.Scripted']),
  ],
  'lambda-extension-types.blood': [
    decl('aws/lambda_runtime/extension.blood', 'struct', 'ExtensionEvents'),
    decl('aws/lambda_runtime/extension.blood', 'struct', 'Registration'),
    decl('aws/lambda_runtime/extension.blood', 'struct', 'ExtensionEvent'),
    decl('aws/lambda_runtime/extension.blood', 'service', 'ExtensionRecorded'),
  ],
  'lambda-events-cognito.blood': [
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CognitoCallerContext'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CognitoPreSignupEvent'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CognitoPreSignupRequest'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CognitoPreSignupResponse'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CognitoPostConfirmationEvent'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CognitoPostConfirmationRequest'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CognitoPreAuthenticationEvent'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CognitoPreAuthenticationRequest'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CognitoPostAuthenticationEvent'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CognitoPostAuthenticationRequest'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CognitoCustomMessageEvent'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CognitoCustomMessageRequest'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CognitoCustomMessageResponse'),
  ],
  'lambda-events-cognito-tokens.blood': [
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CognitoPreTokenGenerationEvent'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CognitoPreTokenGenerationRequest'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CognitoPreTokenGenerationResponse'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CognitoClaimsOverrideDetails'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CognitoGroupConfiguration'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CognitoPreTokenGenerationV2Event'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CognitoPreTokenGenerationV2Request'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CognitoPreTokenGenerationV2Response'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CognitoClaimsAndScopeOverrideDetails'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CognitoIdTokenGeneration'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CognitoAccessTokenGeneration'),
  ],
  'lambda-events-logs.blood': [
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CloudWatchLogsEvent'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CloudWatchLogsRawData'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CloudWatchLogsData'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CloudWatchLogsLogEvent'),
    decl('aws/lambda_runtime/events_more_fns.blood', 'const', 'CLOUDWATCH_LOGS_MAX_BYTES'),
    signatures('aws/lambda_runtime/events_more_fns.blood', ['CloudWatchLogsRawData.decode', 'CloudWatchLogsRawData.decode_within']),
  ],
  'lambda-events-kafka.blood': [
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'KafkaEvent'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'KafkaRecord'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'KafkaSchemaMetadata'),
    decl('aws/lambda_runtime/events_more_fns.blood', 'struct', 'KafkaHeader'),
    signatures('aws/lambda_runtime/events_more_fns.blood', ['KafkaRecord.header']),
  ],
  'lambda-events-ses.blood': [
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'SesEvent'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'SesRecord'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'SesMessage'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'SesMail'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'SesCommonHeaders'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'SesHeader'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'SesReceipt'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'SesVerdict'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'SesReceiptAction'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'SesDisposition'),
  ],
  'lambda-events-cloudformation.blood': [
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CloudFormationCustomResourceRequest'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'CloudFormationCustomResourceResponse'),
    signatures('aws/lambda_runtime/events_more_fns.blood', ['CloudFormationCustomResourceRequest.answer']),
  ],
  'lambda-events-firehose.blood': [
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'FirehoseEvent'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'FirehoseRecord'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'FirehoseKinesisMetadata'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'FirehoseResponse'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'FirehoseResponseRecord'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'FirehoseResponseMetadata'),
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'FirehoseOtfMetadata'),
  ],
  'lambda-events-secrets.blood': [
    decl('aws/lambda_runtime/events_more.blood', 'struct', 'SecretsManagerRotationEvent'),
  ],
  'lambda-events-sqs-sns.blood': [signatures('aws/lambda_runtime/events_more_fns.blood', ['SqsMessage.sns_message'])],
  // New in 1.6.0: the Telemetry API and the Logs API, and the events of four more sources.
  'lambda-telemetry-service.blood': [
    decl('aws/lambda_runtime/telemetry.blood', 'service', 'TelemetryApi'),
    signatures('aws/lambda_runtime/telemetry.blood', ['run_telemetry_extension']),
  ],
  'lambda-telemetry-subscription.blood': [
    decl('aws/lambda_runtime/telemetry.blood', 'const', 'TELEMETRY_API_VERSION'),
    decl('aws/lambda_runtime/telemetry.blood', 'const', 'LOGS_API_VERSION'),
    decl('aws/lambda_runtime/telemetry.blood', 'const', 'TELEMETRY_SCHEMA_VERSION'),
    decl('aws/lambda_runtime/telemetry.blood', 'const', 'LOGS_SCHEMA_VERSION'),
    decl('aws/lambda_runtime/telemetry.blood', 'struct', 'TelemetrySubscription'),
    decl('aws/lambda_runtime/telemetry.blood', 'struct', 'TelemetryTypes'),
    decl('aws/lambda_runtime/telemetry.blood', 'struct', 'TelemetryBuffering'),
    decl('aws/lambda_runtime/telemetry.blood', 'struct', 'TelemetrySubscribed'),
  ],
  'lambda-telemetry-layers.blood': [
    decl('aws/lambda_runtime/telemetry_live.blood', 'struct', 'TelemetryOptions'),
    layerHeads('aws/lambda_runtime/telemetry_live.blood', ['TelemetryApi.Live']),
    layerHeads('aws/lambda_runtime/telemetry.blood', ['TelemetryApi.Scripted']),
    decl('aws/lambda_runtime/telemetry.blood', 'service', 'TelemetryRecorded'),
  ],
  'lambda-telemetry-event.blood': [
    decl('aws/lambda_runtime/telemetry.blood', 'struct', 'TelemetryEvent'),
    signatures('aws/lambda_runtime/telemetry.blood', [
      'TelemetryEvent.is_platform',
      'TelemetryEvent.is_function_log',
      'TelemetryEvent.is_extension_log',
      'TelemetryEvent.log_line',
      'TelemetryEvent.init_start',
      'TelemetryEvent.init_runtime_done',
      'TelemetryEvent.init_report',
      'TelemetryEvent.start',
      'TelemetryEvent.runtime_done',
      'TelemetryEvent.report',
      'TelemetryEvent.end',
      'TelemetryEvent.restore_start',
      'TelemetryEvent.restore_runtime_done',
      'TelemetryEvent.restore_report',
      'TelemetryEvent.extension_state',
      'TelemetryEvent.subscription_state',
      'TelemetryEvent.logs_dropped',
      'TelemetryEvent.batch',
      'TelemetryEvent.function_log',
      'TelemetryEvent.of',
    ]),
  ],
  'lambda-telemetry-records.blood': [
    decl('aws/lambda_runtime/telemetry.blood', 'struct', 'TelemetryInvocation'),
    decl('aws/lambda_runtime/telemetry.blood', 'struct', 'TelemetryMetrics'),
    decl('aws/lambda_runtime/telemetry.blood', 'struct', 'TelemetrySpan'),
    decl('aws/lambda_runtime/telemetry.blood', 'struct', 'TelemetryInitStart'),
    decl('aws/lambda_runtime/telemetry.blood', 'struct', 'TelemetryPhase'),
    decl('aws/lambda_runtime/telemetry.blood', 'struct', 'TelemetryExtensionState'),
    decl('aws/lambda_runtime/telemetry.blood', 'struct', 'TelemetrySubscriptionState'),
    decl('aws/lambda_runtime/telemetry.blood', 'struct', 'TelemetryDropped'),
  ],
  'lambda-events-cognito-challenge.blood': [
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'CognitoChallengeResult'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'CognitoDefineAuthChallengeEvent'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'CognitoDefineAuthChallengeRequest'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'CognitoDefineAuthChallengeResponse'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'CognitoCreateAuthChallengeEvent'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'CognitoCreateAuthChallengeRequest'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'CognitoCreateAuthChallengeResponse'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'CognitoVerifyAuthChallengeEvent'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'CognitoVerifyAuthChallengeRequest'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'CognitoVerifyAuthChallengeResponse'),
  ],
  'lambda-events-cognito-more.blood': [
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'CognitoMigrateUserEvent'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'CognitoMigrateUserRequest'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'CognitoMigrateUserResponse'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'CognitoCustomSenderEvent'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'CognitoCustomSenderRequest'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'CognitoInboundFederationEvent'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'CognitoInboundFederationRequest'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'CognitoInboundFederationAttributes'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'CognitoInboundFederationResponse'),
  ],
  'lambda-events-mq.blood': [
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'ActiveMqEvent'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'ActiveMqMessage'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'ActiveMqDestination'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'RabbitMqEvent'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'RabbitMqMessage'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'RabbitMqBasicProperties'),
    signatures('aws/lambda_runtime/events_1_6_fns.blood', ['RabbitMqBasicProperties.header_text']),
  ],
  'lambda-events-documentdb.blood': [
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'DocumentDbEvent'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'DocumentDbRecord'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'DocumentDbChange'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'DocumentDbNamespace'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'DocumentDbUpdateDescription'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'DocumentDbTruncatedArray'),
    signatures('aws/lambda_runtime/events_1_6_fns.blood', ['DocumentDbChange.changed_at']),
  ],
  'lambda-events-iot.blood': [
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'IotCustomAuthorizerRequest'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'IotProtocolData'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'IotTlsContext'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'IotHttpContext'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'IotMqttContext'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'IotConnectionMetadata'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'IotCustomAuthorizerResponse'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'IotPreProvisioningHookRequest'),
    decl('aws/lambda_runtime/events_1_6.blood', 'struct', 'IotPreProvisioningHookResponse'),
  ],

  // The transfer manager, `aws.s3transfer`: its numbers, its options, what its functions take and
  // answer, and tests that pin down what the guide says of it.
  'transfer-constants.blood': [
    decl('aws/s3transfer/transfer.blood', 'const', 'DEFAULT_PART_SIZE'),
    decl('aws/s3transfer/transfer.blood', 'const', 'DEFAULT_CONCURRENCY'),
    decl('aws/s3transfer/transfer.blood', 'const', 'MIN_PART_SIZE'),
    decl('aws/s3transfer/transfer.blood', 'const', 'MAX_PART_SIZE'),
    decl('aws/s3transfer/transfer.blood', 'const', 'MAX_PARTS'),
  ],
  'transfer-checksum.blood': [decl('aws/s3transfer/transfer.blood', 'enum', 'ObjectChecksum')],
  'transfer-functions.blood': [
    signatures('aws/s3transfer/upload.blood', ['upload', 'upload_bytes', 'upload_file']),
    signatures('aws/s3transfer/download.blood', ['download', 'download_bytes', 'download_file']),
    signatures('aws/s3transfer/transfer.blood', ['part_size_for']),
  ],
  'transfer-results.blood': [
    decl('aws/s3transfer/upload.blood', 'enum', 'UploadAnswer'),
    decl('aws/s3transfer/upload.blood', 'struct', 'Uploaded'),
    decl('aws/s3transfer/download.blood', 'struct', 'Downloaded'),
  ],
  'test-transfer-found.blood': [
    comment('aws/s3transfer/upload_tests.blood'),
    decl('aws/s3transfer/upload_tests.blood', 'fn', 'stored_as_sent'),
    () => testSource(read('aws/s3transfer/upload_tests.blood'), 'a completion that S3 no longer knows the upload of succeeded where the object is there'),
  ],
  'test-transfer-none.blood': [
    test('aws/s3transfer/wire_tests.blood', 'an upload that states no checksum still has the checksums the client adds, until the configuration says otherwise'),
  ],
  'test-transfer-not-a-file.blood': [test('aws/s3transfer/upload_tests.blood', 'what is no regular file is refused, and no empty object is stored')],

  // Endpoint discovery where a model allows it, the redirect to the region of a bucket, and
  // Amazon S3 Control.
  'endpoint-discovery.blood': [decl('aws/config.blood', 'enum', 'EndpointDiscovery')],
  'test-discovery-optional.blood': [
    comment('codegen/generated_endpoint_tests.blood'),
    decl('codegen/generated_endpoint_tests.blood', 'struct', 'Found'),
    decl('codegen/generated_endpoint_tests.blood', 'const', 'DDB_AT_ACCOUNT'),
    decl('codegen/generated_endpoint_tests.blood', 'const', 'DDB_AT_CELL'),
    decl('codegen/generated_endpoint_tests.blood', 'const', 'DDB_ASKED_AT_ACCOUNT'),
    decl('codegen/generated_endpoint_tests.blood', 'const', 'DDB_ASKED_AT_REGION'),
    () =>
      testSource(
        read('codegen/generated_endpoint_tests.blood'),
        'DynamoDB asks where its calls go only when the settings turn discovery on, and a discovered address stands in for the endpoint of the account',
      ),
  ],
  'test-discovery-unanswered.blood': [
    test('aws/discovery_tests.blood', 'a discovery that gets no answer sends such a call to the regional endpoint, and the service is asked again a minute later'),
  ],
  'call-s3redirect.blood': [decl('aws/s3redirect.blood', 'layer', 'Call.S3Redirect', { doc: false })],
  'bucket-region.blood': [decl('aws/s3redirect.blood', 'struct', 'BucketRegion')],
  'test-s3redirect.blood': [
    comment('codegen/generated_s3_redirect_tests.blood'),
    decl('codegen/generated_s3_redirect_tests.blood', 'fn', 'redirect_config'),
    decl('codegen/generated_s3_redirect_tests.blood', 'fn', 'elsewhere'),
    decl('codegen/generated_s3_redirect_tests.blood', 'fn', 'permanent_redirect'),
    () =>
      testSource(
        read('codegen/generated_s3_redirect_tests.blood'),
        'a call that is refused with a 301 and the region of the bucket is sent again there, and the next call goes there at once',
      ),
  ],
  'test-s3redirect-upload.blood': [
    test('codegen/generated_s3_redirect_tests.blood', 'an upload that is written piece by piece is not sent again, and the next one starts where the bucket is'),
  ],
  'test-s3control-outposts.blood': [
    comment('codegen/generated_s3control_tests.blood'),
    decl('codegen/generated_s3control_tests.blood', 'fn', 'outpost_access_point'),
    decl('codegen/generated_s3control_tests.blood', 'fn', 'access_point_goes'),
    () => testSource(read('codegen/generated_s3control_tests.blood'), 'an access point on an outpost, named by its ARN, is called at the Outposts endpoint of the region'),
  ],
  'test-endpoint-headers.blood': [test('aws/call_tests.blood', 'a header the endpoint asks for takes the place of one of that name the request has')],

  // Authentication other than a signature.
  'unsigned-operation.blood': [comment('aws/sts/service.blood'), service('aws/sts/service.blood', ['assume_role_with_web_identity'])],
}

/**
 * `name -> { file, heading }`: the first table under a heading of a Markdown file of the
 * repository, as it is written there. The README's table of where calls go is quoted this
 * way, so that the site and the README cannot say different things.
 */
export const QUOTED_TABLES = {
  'where-calls-go.md': { file: 'README.md', heading: '### Where a call goes' },
}

function quotedTable({ file, heading }) {
  const lines = read(file).split('\n')
  const at = lines.indexOf(heading)
  if (at < 0) throw new Error(`${file} has no heading "${heading}"`)
  let from = at + 1
  while (from < lines.length && !lines[from].startsWith('|') && !lines[from].startsWith('#')) from++
  if (from >= lines.length || !lines[from].startsWith('|')) throw new Error(`${file} has no table under "${heading}"`)
  let to = from
  while (to < lines.length && lines[to].startsWith('|')) to++
  return lines.slice(from, to).join('\n') + '\n'
}

/**
 * `name -> { file, struct, as, notes, more, omit, kinds }`: a table with a row for each field
 * of a structure. `as: 'keys'` writes the fields as the keys of an attribute: `label: "..."`,
 * `flattened: true`.
 *
 * The meaning of a field is its `///` comment. `notes` gives the meaning of a field that has
 * none in the source, in this site's own words; a note for a field that has a comment, or
 * for a field that is gone, fails the build. `more` adds rows for keys that are not fields
 * of the structure. `omit` names the fields that are not keys of the attribute, and `kinds`
 * says what a key takes when that is not what the field holds: both fail the build for a
 * field that is gone.
 */
export const TABLES = {
  'config.md': { file: 'aws/config.blood', struct: 'Config' },
  'credentials.md': {
    file: 'aws/credentials.blood',
    struct: 'Credentials',
  },
  'error.md': {
    file: 'aws/error.blood',
    struct: 'Error',
  },
  // One structure for the three retry layers since 1.0: both tables are of it.
  'retry-policy.md': { file: 'aws/retry.blood', struct: 'RetryPolicy' },
  'retry-strategy.md': { file: 'aws/retry.blood', struct: 'RetryPolicy' },
  'request.md': {
    file: 'aws/call.blood',
    struct: 'Request',
  },
  'crt-options.md': { file: 'aws/crt/crt.blood', struct: 'Options' },
  'upload-options.md': { file: 'aws/upload.blood', struct: 'BodyOptions' },
  'lambda-context.md': { file: 'aws/lambda_runtime/runtime.blood', struct: 'Context' },
  'telemetry-call.md': { file: 'aws/telemetry.blood', struct: 'TelemetryCall' },
  'telemetry-attempt.md': { file: 'aws/telemetry.blood', struct: 'TelemetryAttempt' },
  'telemetry-result.md': { file: 'aws/telemetry.blood', struct: 'TelemetryResult' },
  'lambda-function.md': { file: 'aws/lambda_runtime/runtime.blood', struct: 'Function' },
  'transfer-upload-options.md': { file: 'aws/s3transfer/transfer.blood', struct: 'UploadOptions' },
  'transfer-download-options.md': { file: 'aws/s3transfer/transfer.blood', struct: 'DownloadOptions' },
  'keys-api.md': {
    file: 'aws/call.blood',
    struct: 'Api',
    as: 'keys',
    // The attribute names the function that returns the rule set; the field holds what it returned.
    kinds: { endpoint_rules: 'the path of a function' },
    // Filled for each call by the client, from `@aws.op(..., endpoint_params: ...)`.
    omit: ['endpoint_params'],
  },
  'keys-op.md': {
    file: 'aws/rest.blood',
    struct: 'RestOp',
    as: 'keys',
    notes: { method: 'The HTTP method of a REST operation: `GET`, `PUT`.' },
    more: [
      ['token', 'text', 'In an awsJson, awsQuery, ec2Query or rpcv2Cbor service: the key of the input member that is the idempotency token. A REST input marks the member itself, with `@aws.Http(token: true)`.'],
      ['http2', '`true`', 'On an operation of an awsJson service that answers with events: the service sends them over HTTP/2 only (`eventStreamHttp: ["h2"]` in the model), so the call asks for HTTP/2. An operation that returns an `aws.Duplex` goes over HTTP/2 without it.'],
      [
        'presigned_url',
        'text',
        'On an operation of an awsQuery or ec2Query service that copies from another region: the key of the input member that takes a presigned URL of the same operation in the source region, `presigned_url: "PreSignedUrl"`. The client fills it when the caller left it unset. See [Copies from another region](/guide/calling-services#presigned-copies).',
      ],
      [
        'sends_regions',
        '`true`',
        'Beside `presigned_url`: the service takes the regions of the copy as `SourceRegion` and `DestinationRegion` in the call, as EC2 does. Without it the source region is a member of the client alone and is not sent.',
      ],
      ['auth', 'text', 'How the operation is authenticated when that is not the service\'s way: `auth: "none"` for one sent without a signature. See `auth` of `@aws.api`.'],
      [
        'endpoint_params',
        'the path of a function',
        'A function from the input of the operation to the parameters it gives the endpoint rules, `fn(Input) -> Vec<aws.rules.Param>`: `endpoint_params: aws.s3control.endpoint.get_access_point`. The generator writes one for an operation whose input has members the model binds to a rule parameter.',
      ],
    ],
  },
  'keys-http.md': { file: 'aws/rest.blood', struct: 'HttpAttrs', as: 'keys' },
  'keys-xml.md': { file: 'aws/xml_value.blood', struct: 'XmlAttrs', as: 'keys' },
  'keys-query.md': { file: 'aws/query.blood', struct: 'QueryAttrs', as: 'keys' },
  'keys-cbor.md': { file: 'aws/cbor.blood', struct: 'CborAttrs', as: 'keys' },
}

const cell = (text) => text.replace(/\|/g, '\\|')

/** A comment in a table cell: the items of a list in it each start a line. */
const cellText = (text) => cell(prose(text)).replace(/\n- /g, '<br>– ').replace(/\n/g, ' ')

/** The prose of a `///` comment, safe in a table cell: nothing in it is read as HTML or as a template. */
function prose(text) {
  return text
    .split(/(`[^`]*`)/)
    .map((part, at) => (at % 2 === 1 ? part : part.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\{\{/g, '&#123;&#123;')))
    .join('')
}

/**
 * What a field's comment says. A field without one is often explained by the comment of the
 * field before it (`ns_prefix` and `ns_uri`, `key` and `value`): the table then points there.
 */
function meaning(fields, at, notes) {
  const field = fields[at]
  if (field.doc !== '') return field.doc
  if (notes[field.name] !== undefined) return notes[field.name]
  for (let i = at - 1; i >= 0; i--) {
    if (fields[i].doc === '') continue
    const names = new RegExp('[`<]' + field.name.replace(/^r#/, '') + '[`>]')
    return names.test(fields[i].doc) ? `See \`${fields[i].name}\`.` : ''
  }
  return ''
}

function fieldsTable({ file, struct, as, notes = {}, more = [], omit = [], kinds = {} }) {
  const all = structFields(declaration(read(file), 'struct', struct))
  if (all.length === 0) throw new Error(`struct ${struct} of ${file} has no fields`)
  for (const name of [...omit, ...Object.keys(kinds)]) {
    if (!all.some((f) => f.name === name)) throw new Error(`the table names the field ${name}, which ${struct} of ${file} does not have`)
  }
  const fields = all.filter((f) => !omit.includes(f.name))
  for (const name of Object.keys(notes)) {
    const field = fields.find((f) => f.name === name)
    if (!field) throw new Error(`a note is for the field ${name}, which ${struct} of ${file} does not have`)
    if (field.doc !== '') throw new Error(`a note is for the field ${name} of ${struct}, which has a comment of its own now: drop the note`)
  }
  const out = []
  if (as === 'keys') {
    out.push('| Key | Value | Meaning |', '|---|---|---|')
    fields.forEach((f, at) => {
      const value = kinds[f.name] !== undefined ? kinds[f.name] : f.type === 'bool' ? '`true`' : f.type === 'str' ? 'text' : `\`${f.type}\``
      out.push(`| \`${f.name}\` | ${value} | ${cellText(meaning(fields, at, notes))} |`)
    })
    for (const [key, value, text] of more) out.push(`| \`${key}\` | ${value} | ${cellText(text)} |`)
  } else {
    out.push('| Field | Type | Default | Meaning |', '|---|---|---|---|')
    fields.forEach((f, at) => {
      out.push(`| \`${f.name}\` | \`${cell(f.type)}\` | ${f.default === '' ? 'required' : `\`${cell(f.default)}\``} | ${cellText(meaning(fields, at, notes))} |`)
    })
  }
  return out.join('\n') + '\n'
}

/**
 * The error codes the runtime itself makes, read from where it makes them: every
 * `Error { kind: .K, code: "C" ... }` of its sources.
 */
function errorCodes() {
  const kinds = [...declaration(read('aws/error.blood'), 'enum', 'ErrorKind').matchAll(/^ {4}(\w+)$/gm)].map((m) => m[1])
  const found = new Map()
  // A code is written out, or it is a text constant of the runtime, named as it is in its own
  // file (`code: NO_ENDPOINT`) or by its path from another (`code: aws.rules.NO_ENDPOINT`).
  const constants = new Map()
  for (const path of runtimeSources()) {
    for (const m of read(path).matchAll(/^pub const (\w+): str = "(\w+)"$/gm)) {
      if (constants.has(m[1]) && constants.get(m[1]) !== m[2]) throw new Error(`${path}: the constant ${m[1]} has two values in the runtime`)
      constants.set(m[1], m[2])
    }
  }
  for (const path of runtimeSources()) {
    const text = read(path)
    for (const m of text.matchAll(/kind: \.(\w+),\s*code: (?:"(\w+)"|(?:[a-z][a-z0-9_.]*\.)?([A-Z][A-Z0-9_]*)\b)/g)) {
      const code = m[2] !== undefined ? m[2] : constants.get(m[3])
      if (code === undefined) throw new Error(`${path}: an error has the code ${m[3]}, which is not a text constant of the runtime`)
      const key = `${m[1]} ${code}`
      if (!found.has(key)) found.set(key, { kind: m[1], code, files: [] })
      const entry = found.get(key)
      if (!entry.files.includes(path)) entry.files.push(path)
    }
  }
  const rows = [...found.values()].sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind) || (a.code < b.code ? -1 : 1))
  if (rows.length === 0) throw new Error('the runtime makes no error with a literal kind and code')
  // Which promise a code has is the first word of the comment of its constant in `aws.error`:
  // `Stable.` or `Diagnostic.`.
  const promises = new Map()
  for (const m of read('aws/error_codes.blood').matchAll(/^\/\/\/ (Stable|Diagnostic)\.[^\n]*\n(?:\/\/\/[^\n]*\n)*pub const (\w+): str = "(\w+)"$/gm)) {
    promises.set(m[3], { promise: m[1], constant: m[2] })
  }
  if (promises.size === 0) throw new Error('aws/error_codes.blood has no constant whose comment starts with `Stable.` or `Diagnostic.`')
  const out = ['| Kind | Code | Constant | Promise | Made in |', '|---|---|---|---|---|']
  for (const row of rows) {
    const known = promises.get(row.code)
    if (!known) throw new Error(`the runtime makes the code ${row.code}, which has no constant in aws/error_codes.blood that says \`Stable.\` or \`Diagnostic.\``)
    out.push(`| \`${row.kind}\` | \`${row.code}\` | \`aws.error.${known.constant}\` | ${known.promise} | ${row.files.map((f) => `\`${f}\``).join(', ')} |`)
  }
  return out.join('\n') + '\n'
}

/**
 * The codes an error response has when the service sent none: the constants of `aws.error`
 * whose comment says `Service`, with the status each is named after. They are no codes the
 * runtime makes with a literal kind, so `errorCodes` does not find them.
 */
function errorStatusCodes() {
  const text = read('aws/error_codes.blood')
  const out = ['| HTTP status | Code | Constant | Retryable |', '|---|---|---|---|']
  let rows = 0
  for (const m of text.matchAll(/^\/\/\/ Stable\. `Service`: ([^\n]*\n(?:\/\/\/[^\n]*\n)*)pub const (\w+): str = "(\w+)"$/gm)) {
    const doc = m[1].replace(/^\/\/\/ ?/gm, '').replace(/\s+/g, ' ').trim()
    const status = /^HTTP (\d{3}) without a code/.exec(doc)
    if (!status && m[3] !== 'UnknownError') throw new Error(`aws/error_codes.blood: the comment of ${m[2]} does not start with "HTTP NNN without a code"`)
    out.push(`| ${status ? status[1] : 'any other, and an error that ends a stream of events without a code'} | \`${m[3]}\` | \`aws.error.${m[2]}\` | ${/\bRetryable\./.test(doc) ? 'yes' : 'no'} |`)
    rows++
  }
  if (rows === 0) throw new Error('aws/error_codes.blood has no constant whose comment starts with "Stable. `Service`:"')
  return { table: out.join('\n') + '\n', count: rows }
}

/** `{ name: text }` for every excerpt and table. */
export function excerpts() {
  const out = {}
  for (const [name, parts] of Object.entries(SOURCES)) {
    try {
      out[name] = parts.map((part) => part()).join('\n\n') + '\n'
    } catch (e) {
      throw new Error(`excerpt ${name}: ${e.message}`)
    }
  }
  out['error-codes.md'] = errorCodes()
  out['error-status-codes.md'] = errorStatusCodes().table
  for (const [name, spec] of Object.entries(QUOTED_TABLES)) {
    try {
      out[name] = quotedTable(spec)
    } catch (e) {
      throw new Error(`table ${name}: ${e.message}`)
    }
  }
  for (const [name, spec] of Object.entries(TABLES)) {
    try {
      out[name] = fieldsTable(spec)
    } catch (e) {
      throw new Error(`table ${name}: ${e.message}`)
    }
  }
  return out
}
