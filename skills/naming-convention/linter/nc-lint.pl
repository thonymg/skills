#!/usr/bin/env perl
use strict;
use warnings;
use File::Basename qw(basename dirname);
use File::Find ();
use Cwd qw(abs_path);
use JSON::PP ();

my $SCRIPT_DIR = dirname(abs_path($0));
my $SKILL_DIR  = abs_path("$SCRIPT_DIR/..");

my @CHECKS = qw(casing-files casing-identifiers prefixes forbidden class-suffixes
                standalone-suffixes vocabulary);

sub usage_error { print STDERR "nc-lint: $_[0]\n"; exit 2 }

my @TARGETS;
my ($ONLY, $JSON, $SUMMARY, $NOCOLOR, $BASELINE, $PATH_MAP_FILE, $STRIP_PREFIX, $EXACT_BASELINE) = ('', 0, 0, 0, '', '', '', 0);
while (@ARGV) {
    my $a = shift @ARGV;
    if    ($a eq '--only')                 { $ONLY = shift @ARGV // usage_error('--only demande un nom de check') }
    elsif ($a eq '--baseline')             { $BASELINE = shift @ARGV // usage_error('--baseline demande un fichier JSON') }
    elsif ($a eq '--path-map')             { $PATH_MAP_FILE = shift @ARGV // usage_error('--path-map demande un fichier TSV') }
    elsif ($a eq '--strip-prefix')         { $STRIP_PREFIX = shift @ARGV // usage_error('--strip-prefix demande un préfixe') }
    elsif ($a eq '--exact-baseline-paths') { $EXACT_BASELINE = 1 }
    elsif ($a eq '--json')                 { $JSON = 1; $NOCOLOR = 1 }
    elsif ($a eq '--summary')              { $SUMMARY = 1 }
    elsif ($a eq '--no-color')             { $NOCOLOR = 1 }
    elsif ($a =~ /^-/)                     { usage_error("option inconnue : $a") }
    else                                   { push @TARGETS, $a }
}
@TARGETS = ('.') unless @TARGETS;
usage_error("check inconnu : '$ONLY' (attendu : @CHECKS)")
    if $ONLY && !grep { $_ eq $ONLY } @CHECKS;
for my $t (@TARGETS) { usage_error("cible introuvable : $t") unless -e $t }
my %PATH_MAP;
if ($PATH_MAP_FILE) {
    open my $mh, '<', $PATH_MAP_FILE or usage_error("path-map illisible : $PATH_MAP_FILE");
    while (my $line = <$mh>) {
        chomp $line;
        my ($from, $to) = split /\t/, $line, 2;
        $PATH_MAP{$from} = $to if defined $from && defined $to;
    }
    close $mh;
}
my $USE_COLOR = (!$NOCOLOR && -t STDOUT) ? 1 : 0;
sub c { my ($code, $s) = @_; $USE_COLOR ? "\e[${code}m$s\e[0m" : $s }

my %V = map { $_ => {} } qw(PREFIX ENTITY COLLECTION ATTR INFRA UI);
my %FILE_CASING;

sub add_word { my ($cat, $w) = @_; $V{$cat}{lc $w} = 1 if $cat && length $w }

my %CASING_ALIAS = (camelcase => 'camel', camel => 'camel', pascalcase => 'pascal', pascal => 'pascal',
                    'kebab-case' => 'kebab', kebabcase => 'kebab', kebab => 'kebab',
                    snake_case => 'snake', snakecase => 'snake', snake => 'snake');

sub parse_vocab_file {
    my ($file, $default_cat, $section_map) = @_;
    open my $fh, '<', $file or return;
    my $cat = $default_cat;
    while (my $line = <$fh>) {
        if ($line =~ /^##+\s*(.+?)\s*$/) {
            my $section = $1;
            $cat = $default_cat;
            for my $k (keys %$section_map) {
                $cat = $section_map->{$k} if $section =~ /\Q$k\E/i;
            }
            next;
        }
        if (defined $cat && $cat eq 'FILE_CASING') {
            if ($line =~ /^\|\s*`\.?([A-Za-z0-9]+)`\s*\|\s*`?([A-Za-z_-]+)`?/) {
                my $casing = $CASING_ALIAS{lc $2};
                $FILE_CASING{lc $1}{$casing} = 1 if $casing;
            }
            next;
        }
        add_word($cat, $1) if $line =~ /^\|\s*`([A-Za-z][A-Za-z0-9_]*)`/;
    }
    close $fh;
}

parse_vocab_file("$SKILL_DIR/vocabulary/prefixes.md",               'PREFIX', {});
parse_vocab_file("$SKILL_DIR/vocabulary/suffixes-entities.md",      'ENTITY',
                 { 'Collection' => 'COLLECTION' });
parse_vocab_file("$SKILL_DIR/vocabulary/suffixes-attributes.md",    'ATTR',   {});
parse_vocab_file("$SKILL_DIR/vocabulary/suffixes-infrastructure.md",'INFRA',  {});
parse_vocab_file("$SKILL_DIR/vocabulary/suffixes-ui.md",            'UI',     {});

my $custom_map = {
    'Custom Prefixes'                => 'PREFIX',
    'Custom Entity Suffixes'         => 'ENTITY',
    'Custom Attribute Suffixes'      => 'ATTR',
    'Custom Infrastructure Suffixes' => 'INFRA',
    'Custom UI Suffixes'             => 'UI',
    'Custom File Casing'             => 'FILE_CASING',
};
sub find_custom_vocab {
    my ($root) = @_;
    my @hits;
    my $dir = -d $root ? abs_path($root) : abs_path(dirname($root));
    return unless defined $dir;

    File::Find::find({ wanted => sub {
        $File::Find::prune = 1, return if -d $_ && /^(node_modules|\.git|dist|build|vendor)$/;
        push @hits, $File::Find::name
            if -f $_ && $_ eq 'custom.md' && $File::Find::dir =~ m{vocabulary/?$};
    }, no_chdir => 0 }, $dir) if -d $dir;

    my $walk = $dir;
    while (1) {
        my $candidate = "$walk/vocabulary/custom.md";
        push @hits, $candidate if -f $candidate;
        last if -e "$walk/.git" || $walk eq '/';
        my $parent = dirname($walk);
        last if $parent eq $walk;
        $walk = $parent;
    }

    my %seen; return grep { !$seen{$_}++ } sort @hits;
}
my %custom_seen;
for my $t (@TARGETS) {
    my $vt = (exists $PATH_MAP{$t} && -e $PATH_MAP{$t}) ? $PATH_MAP{$t} : $t;
    for my $cf (find_custom_vocab($vt)) {
        next if $custom_seen{$cf}++;
        parse_vocab_file($cf, undef, $custom_map);
    }
}

my %VAGUE       = map { $_ => 1 } qw(data info temp tmp flag misc stuff thing);
my %STANDALONE  = map { $_ => 1 } qw(manager handler helper processor util controller service);
my %UNIT_AMBIG  = map { $_ => 1 } qw(duration timeout delay interval ttl);
my %NUM_OK      = map { $_ => 1 } qw(base64 sha1 sha256 sha512 md5 utf8 utf16 oauth2
                                     http2 http3 i18n a11y l10n x509 s3 ec2 vec2 vec3 vec4
                                     mat3 mat4 int8 int16 int32 int64 uint8 uint16 uint32
                                     float32 float64 argon2 md4 ipv4 ipv6 base32 crc32);
my $NUM_OK_PATTERN = qr/^(?:h[1-6]|col\d+|row\d+|md\d+|lg\d+|sm\d+|xl\d+|xs\d+|
                          px\d+|mt\d+|mb\d+|ml\d+|mr\d+|mx\d+|my\d+|
                          pt\d+|pb\d+|pl\d+|pr\d+|px\d+|py\d+|z\d+)$/ix;
my %STRUCTURAL  = map { $_ => 1 } qw(to from in by per of
                                     ms millis milliseconds seconds secs minutes mins hours days
                                     weeks months years px bytes kb mb gb percent);
my %EXEMPT_FN = map { $_ => 1 } qw(
    constructor tostring valueof tojson tolocalestring main
    render getderivedstatefromprops componentdidmount componentdidupdate
    componentwillunmount shouldcomponentupdate getsnapshotbeforeupdate
    ngoninit ngondestroy ngafterviewinit ngaftercontentinit ngonchanges ngdocheck
    ngafterviewchecked ngaftercontentchecked
    beforeeach aftereach beforeall afterall setup teardown set_up tear_down
    describe it test expect assert suite bench
    initialize index show new edit destroy up down change perform call
    to_s to_h to_a to_json each method_missing respond_to_missing
);
my $RB_FRAMEWORK_FN = qr/^(?:current_\w+|to_\w+|\w+_params)$/;
my $GO_IMPOSED_FN = qr/^(?:main|init|Test\w*|Benchmark\w*|Example\w*|Fuzz\w*|String|GoString|Format|Error|Unwrap|Is|As|MarshalJSON|UnmarshalJSON|MarshalText|UnmarshalText|MarshalBinary|UnmarshalBinary|Scan|Value|ServeHTTP|Len|Less|Swap|Read|Write|Close|Seek|ReadFrom|WriteTo|Lock|Unlock)$/;
my $COMPONENT_FACTORY = qr/^(?:defineComponent|defineAsyncComponent|forwardRef|React\.forwardRef|
                             memo|React\.memo|styled\.|styled\()/x;
my %KEYWORDS = map { $_ => 1 } qw(if else for while switch case catch try return throw
    typeof instanceof new delete void yield await super this import export default
    do in of let const var function class extends implements with as from);

sub tokens {
    my ($name) = @_;
    $name =~ s/^_+//;
    $name =~ s/[?!]$//;
    $name =~ s/_+$//;
    return () unless length $name;
    my @parts = split /_+/, $name;
    my @out;
    for my $p (@parts) {
        $p =~ s/([a-z0-9])([A-Z])/$1 $2/g;
        $p =~ s/([A-Z]+)([A-Z][a-z])/$1 $2/g;
        for my $t (grep { length } split /\s+/, $p) {
            if (!$NUM_OK{lc $t} && $t =~ /^([A-Za-z]+)([0-9]+)$/) { push @out, $1, $2 }
            else                                                  { push @out, $t }
        }
    }
    return @out;
}
sub in_vocab { my ($tok, @cats) = @_; for (@cats) { return 1 if $V{$_}{lc $tok} } 0 }
sub is_entity_like {
    my ($tok) = @_;
    return 1 if in_vocab($tok, 'ENTITY', 'COLLECTION');
    return 1 if $tok =~ /es$/i && in_vocab(substr($tok, 0, -2), 'ENTITY', 'COLLECTION');
    return 1 if $tok =~ /s$/i  && in_vocab(substr($tok, 0, -1), 'ENTITY', 'COLLECTION');
    0;
}
sub is_known_token {
    my ($tok) = @_;
    return 1 if $tok =~ /^[0-9]+$/ || length($tok) == 1;
    return 1 if $STRUCTURAL{lc $tok} || $NUM_OK{lc $tok} || $VAGUE{lc $tok};
    for my $t ($tok, ($tok =~ /es$/i ? substr($tok, 0, -2) : ()), ($tok =~ /s$/i ? substr($tok, 0, -1) : ())) {
        return 1 if in_vocab($t, keys %V);
    }
    0;
}

sub is_camel  { $_[0] =~ /^[a-z][a-zA-Z0-9]*$/ }
sub is_pascal { $_[0] =~ /^[A-Z][a-zA-Z0-9]*$/ }
sub is_snake  { $_[0] =~ /^[a-z_][a-z0-9_]*$/ }
sub is_scream { $_[0] =~ /^[A-Z][A-Z0-9_]*$/ }
sub is_kebab  { $_[0] =~ /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/ }

sub map_file {
    my ($file) = @_;
    $file = $PATH_MAP{$file} if exists $PATH_MAP{$file};
    $file =~ s/^\Q$STRIP_PREFIX\E// if length $STRIP_PREFIX;
    return $file;
}

my @F;
sub add {
    my ($cat, $rule, $sev, $file, $line, $name, $msg) = @_;
    return if $ONLY && $ONLY ne $cat;
    push @F, { cat => $cat, rule => $rule, sev => $sev, file => map_file($file),
               line => $line, name => $name, msg => $msg };
}

my $ADD_CUSTOM = 'propose l\'ajout dans vocabulary/custom.md (après confirmation de l\'utilisateur) si le mot est voulu';

sub check_identifier {
    my ($file, $id) = @_;
    my ($name, $line, $kind, $lang) = @$id{qw(name line kind lang)};
    return unless defined $name && length $name;
    return if $KEYWORDS{lc $name};
    my $bare = $name; $bare =~ s/^_+//; $bare =~ s/[?!]$//;
    my @tok  = tokens($name);
    return unless @tok;
    my $exempt_fn = $EXEMPT_FN{lc $bare} || $bare =~ /^test_/i || $name =~ /^__\w+__$/
                 || ($lang eq 'rb' && $bare =~ $RB_FRAMEWORK_FN)
                 || ($lang eq 'go' && $bare =~ $GO_IMPOSED_FN);

    my $want;
    if ($lang eq 'go') { $want = 'MixedCaps' }
    elsif ($kind =~ /^(class|type|component)$/) { $want = 'PascalCase' }
    elsif ($kind eq 'const' && is_scream($name)) { $want = undef }
    elsif ($lang eq 'py' || $lang eq 'rb') {
        $want = ($kind eq 'const') ? 'SCREAMING_SNAKE_CASE' : 'snake_case';
    }
    else { $want = 'camelCase' }
    my $screaming_var = ($kind eq 'variable' && $lang !~ /^(py|rb)$/ && is_scream($bare));
    if (defined $want && !$screaming_var) {
        my $ok = $want eq 'MixedCaps'            ? (is_camel($bare) || is_pascal($bare))
               : $want eq 'PascalCase'           ? is_pascal($bare)
               : $want eq 'snake_case'           ? is_snake($bare)
               : $want eq 'SCREAMING_SNAKE_CASE' ? (is_scream($bare) || is_snake($bare))
               :                                   is_camel($bare);
        add('casing-identifiers', 'CASING', 'error', $file, $line, $name,
            "attendu en $want pour un(e) $kind") unless $ok;
    }
    add('casing-identifiers', 'SCREAMING', 'error', $file, $line, $name,
        'SCREAMING_SNAKE_CASE réservé aux constantes immuables (const)')
        if $kind eq 'variable' && $lang !~ /^(py|rb)$/ && is_scream($bare);

    my $has_vague = 0;
    for my $t (@tok) {
        next unless $VAGUE{lc $t};
        $has_vague = 1;
        add('forbidden', 'VAGUE', 'error', $file, $line, $name,
            "token vague '$t' — utilise un terme précis du vocabulaire");
        last;
    }

    add('forbidden', 'NUMBERED', 'error', $file, $line, $name,
        'identifiant numéroté — nomme le concept explicitement')
        if $bare =~ /[0-9]$/ && !$NUM_OK{lc $bare} && !is_scream($bare) && $bare !~ $NUM_OK_PATTERN;

    if (@tok && $UNIT_AMBIG{lc $tok[-1]} && $name !~ /[Ii]n[A-Z_]/) {
        add('forbidden', 'UNIT', 'warning', $file, $line, $name,
            "unité ambiguë — ex: ${bare}InSeconds, ${bare}InMs");
    }

    my $is_fn = ($kind =~ /^(function|method)$/);
    if ($is_fn && !$exempt_fn) {
        unless ($lang eq 'rb' && $name =~ /\?$/) {
            add('prefixes', 'PREFIX', 'error', $file, $line, $name,
                "ne commence pas par un préfixe approuvé — $ADD_CUSTOM")
                unless in_vocab($tok[0], 'PREFIX');
        }
        add('prefixes', 'COMPOUND', 'error', $file, $line, $name,
            'verbe composé interdit — une seule action par méthode')
            if grep { lc($_) eq 'and' || lc($_) eq 'or' } @tok[1 .. $#tok];
    }

    my ($entity_warned, $suffix_err) = (0, 0);
    if ($kind eq 'class' || $kind eq 'component') {
        my $last = $tok[-1];
        if ($kind eq 'class') {
            my $ok = in_vocab($last, 'INFRA', 'UI', 'COLLECTION')
                  || $bare =~ /Error$/
                  || ($id->{base} // '') =~ /(?:Error|Exception)$/
                  || is_entity_like($bare)
                  || is_entity_like($last)
                  || $STANDALONE{lc $bare};
            unless ($ok) {
                $suffix_err = 1;
                add('class-suffixes', 'SUFFIX', 'error', $file, $line, $name,
                    'suffixe non reconnu — attend un suffixe infra/UI ou une entité du vocabulaire');
            }
        }
        if ($STANDALONE{lc $bare}) {
            add('standalone-suffixes', 'STANDALONE', 'error', $file, $line, $name,
                "suffixe seul sans entité — ex: User$bare, Order$bare");
        }
        elsif (@tok > 1 && $STANDALONE{lc $last} && !$has_vague) {
            my $head = join '', @tok[0 .. $#tok - 1];
            unless (is_entity_like($head) || is_entity_like($tok[-2])) {
                $entity_warned = 1;
                add('standalone-suffixes', 'ENTITY?', 'warning', $file, $line, $name,
                    "'$head' n'est pas une entité du vocabulaire — $ADD_CUSTOM");
            }
        }
    }

    return if $exempt_fn || $entity_warned;
    return if $bare =~ /Error$/;
    my @check = $is_fn ? @tok[1 .. $#tok] : @tok;
    pop @check if $suffix_err;
    my @unknown = grep { !is_known_token($_)
                         && !$STANDALONE{lc $_}
                         && lc($_) ne 'and' && lc($_) ne 'or' } @check;
    if (@unknown) {
        my %u; @unknown = grep { !$u{lc $_}++ } @unknown;
        add('vocabulary', 'VOCAB?', 'warning', $file, $line, $name,
            'hors vocabulaire : ' . join(', ', @unknown) . " — $ADD_CUSTOM");
    }
}

my $TS_MODS = qr/(?:export|default|public|private|protected|static|async|override|abstract|readonly|declare)\s+/;

sub extract_ts {
    my ($file, $lines, $is_jsx) = @_;
    my @ids;
    my $in_comment = 0;
    my $lineno = 0;
    for my $raw (@$lines) {
        $lineno++;
        my $l = $raw;
        if ($in_comment) { $in_comment = 0 if $l =~ m{\*/}; next }
        $in_comment = 1 if $l =~ m{/\*} && $l !~ m{\*/};
        next if $l =~ m{^\s*(//|\*|/\*)};
        next if $l =~ /^\s*$/;

        if ($l =~ /^\s*(?:$TS_MODS)*class\s+([A-Za-z_]\w*)(?:\s*<[^>]*>)?(?:\s+extends\s+([\w.]+))?/) {
            push @ids, { name => $1, line => $lineno, kind => 'class', lang => 'ts', base => $2 }; next;
        }
        if ($l =~ /^\s*(?:$TS_MODS)*(?:interface|type|enum)\s+([A-Za-z_]\w*)/) {
            push @ids, { name => $1, line => $lineno, kind => 'type', lang => 'ts' }; next;
        }
        if ($l =~ /^\s*(?:$TS_MODS)*function\s*\*?\s*([A-Za-z_]\w*)\s*[(<]/) {
            my $n = $1;
            my $kind = ($is_jsx && $n =~ /^[A-Z]/) ? 'component' : 'function';
            push @ids, { name => $n, line => $lineno, kind => $kind, lang => 'ts' }; next;
        }
        if ($l =~ /^\s*(?:export\s+)?(const|let|var)\s+([A-Za-z_]\w*)\s*(?::[^=]+)?=\s*(.*)$/) {
            my ($decl, $n, $rhs) = ($1, $2, $3);
            next if $rhs =~ /^(?:await\s+)?(?:require|import)\s*\(/;
            my $is_fn = ($rhs =~ /^(?:async\s+)?(?:function\b|\([^()]*\)\s*(?::[^=]*)?=>|[A-Za-z_]\w*\s*=>|<[^>]*>\s*\()/) ? 1 : 0;
            my $is_component = $n =~ /^[A-Z]/ && ($is_jsx || $rhs =~ $COMPONENT_FACTORY);
            my $kind = $is_component ? 'component'
                     : $is_fn        ? 'function'
                     : ($decl eq 'const' ? 'const' : 'variable');
            push @ids, { name => $n, line => $lineno, kind => $kind, lang => 'ts' }; next;
        }
        if ($l =~ /^\s*(?:export\s+)?(?:const|let|var)\s*\{([^}]*)\}\s*=/) {
            for my $part (split /,/, $1) {
                push @ids, { name => $1, line => $lineno, kind => 'variable', lang => 'ts' }
                    if $part =~ /:\s*([A-Za-z_]\w*)\s*$/;
            }
            next;
        }
        if ($l =~ /^\s*(?:export\s+)?(?:const|let|var)\s*\[([^\]]*)\]\s*=/) {
            for my $part (split /,/, $1) {
                push @ids, { name => $1, line => $lineno, kind => 'variable', lang => 'ts' }
                    if $part =~ /^\s*([A-Za-z_]\w*)\s*$/;
            }
            next;
        }
        if ($l =~ /^\s+(?:$TS_MODS)*(?:get|set)\s+([A-Za-z_]\w*)\s*\(\s*[^()]*\)\s*(?::[^{;]+)?\s*\{\s*$/) {
            push @ids, { name => $1, line => $lineno, kind => 'property', lang => 'ts' }; next;
        }
        if ($l =~ /^\s+(?:$TS_MODS)*([A-Za-z_]\w*)\s*(?:<[^<>()]*>)?\s*\([^()]*\)\s*(?:\{|:[^{;]+[;{])\s*$/) {
            push @ids, { name => $1, line => $lineno, kind => 'method', lang => 'ts' }; next;
        }
        if ($l =~ /^\s+(?:$TS_MODS)*([A-Za-z_]\w*)\s*(?::[^=]+)?=\s*(?:async\s*)?\([^()]*\)\s*(?::[^=]*)?=>/) {
            push @ids, { name => $1, line => $lineno, kind => 'method', lang => 'ts' }; next;
        }
        if ($l =~ /^\s+(?:private|public|protected|readonly|static)\s+(?:$TS_MODS)*([A-Za-z_]\w*)\s*[:=]/) {
            push @ids, { name => $1, line => $lineno, kind => 'property', lang => 'ts' }; next;
        }
    }
    return @ids;
}

sub extract_svelte {
    my ($file, $lines) = @_;
    my $text = join "\n", @$lines;
    my ($script, $pos) = ('', 0);
    while ($text =~ /<script\b[^>]*>(.*?)<\/script>/gs) {
        my ($s, $e) = ($-[1], $+[1]);
        (my $gap = substr($text, $pos, $s - $pos)) =~ s/[^\n]//g;
        $script .= $gap . substr($text, $s, $e - $s);
        $pos = $e;
    }
    (my $tail = substr($text, $pos)) =~ s/[^\n]//g;
    $script .= $tail;
    my @ids = extract_ts($file, [ split /\n/, $script, -1 ], 0);
    my $line_at = sub { my ($src, $at) = @_; 1 + (substr($src, 0, $at) =~ tr/\n//) };
    while ($script =~ /\b(?:let|const)\s*\{(.*?)\}\s*(?::[^=]*)?=\s*\$props\s*\(/gs) {
        my ($body, $start) = ($1, $-[1]);
        my ($depth, $from) = (0, 0);
        for my $i (0 .. length($body)) {
            my $ch = $i < length($body) ? substr($body, $i, 1) : ',';
            $depth++ if $ch =~ /[(\[{]/;
            $depth-- if $ch =~ /[)\]}]/;
            next unless $ch eq ',' && $depth <= 0;
            my $part = substr($body, $from, $i - $from);
            my $off = $from;
            $from = $i + 1;
            my $name = $part =~ /^\s*[\w\$]+\s*:\s*([A-Za-z_]\w*)/ ? $1
                     : $part =~ /^\s*(?:\.\.\.)?([A-Za-z_]\w*)/   ? $1
                     : next;
            my ($lead) = $part =~ /^(\s*)/;
            push @ids, { name => $name, line => $line_at->($script, $start + $off + length $lead), kind => 'variable', lang => 'ts' };
        }
    }
    while ($text =~ /\{#snippet\s+([A-Za-z_]\w*)\s*\(/g) {
        push @ids, { name => $1, line => $line_at->($text, $-[1]), kind => 'variable', lang => 'ts' };
    }
    return @ids;
}

sub extract_go {
    my ($file, $lines) = @_;
    my @ids;
    my ($in_comment, $lineno, $depth, $block) = (0, 0, 0, '');
    my %kind_of = (var => 'variable', const => 'const', type => 'type');
    for my $raw (@$lines) {
        $lineno++;
        my $l = $raw;
        if ($in_comment) { $in_comment = 0 if $l =~ m{\*/}; next }
        if ($l =~ m{^\s*/\*} && $l !~ m{\*/}) { $in_comment = 1; next }
        next if $l =~ m{^\s*//} || $l =~ /^\s*$/;
        (my $code = $l) =~ s{\s//.*$}{};
        $code =~ s/"(?:[^"\\]|\\.)*"|`[^`]*`/""/g;
        if ($depth == 0) {
            my @names;
            my $kind;
            if ($block) {
                if ($code =~ /^\s*\)/) { $block = '' }
                elsif ($code =~ /^\s*([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)/) { @names = split /\s*,\s*/, $1; $kind = $kind_of{$block} }
            }
            elsif ($code =~ /^func\s*\([^)]*\)\s*([A-Za-z_]\w*)\s*[\[(]/) { @names = ($1); $kind = 'method' }
            elsif ($code =~ /^func\s+([A-Za-z_]\w*)\s*[\[(]/)             { @names = ($1); $kind = 'function' }
            elsif ($code =~ /^(var|const|type)\s*\(\s*$/)                   { $block = $1 }
            elsif ($code =~ /^type\s+([A-Za-z_]\w*)/)                        { @names = ($1); $kind = 'type' }
            elsif ($code =~ /^(var|const)\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)/) { @names = split /\s*,\s*/, $2; $kind = $kind_of{$1} }
            for my $n (grep { $_ ne '_' } @names) {
                push @ids, { name => $n, line => $lineno, kind => $kind, lang => 'go' };
            }
        }
        my $open  = () = $code =~ /\{/g;
        my $close = () = $code =~ /\}/g;
        $depth += $open - $close;
        $depth = 0 if $depth < 0;
    }
    return @ids;
}

sub extract_py {
    my ($file, $lines) = @_;
    my @ids; my $lineno = 0;
    my $decorator = '';
    for my $l (@$lines) {
        $lineno++;
        next if $l =~ /^\s*#/ || $l =~ /^\s*$/;
        if ($l =~ /^\s*@([\w.]+)/) { $decorator = $1; next }
        if ($l =~ /^(\s*)(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/) {
            my ($indent, $n) = ($1, $2);
            my $kind = $decorator =~ /(?:^|\.)(?:property|cached_property|setter|getter|deleter)$/ ? 'property'
                     : length($indent) ? 'method' : 'function';
            $decorator = '';
            push @ids, { name => $n, line => $lineno, kind => $kind, lang => 'py' }; next;
        }
        $decorator = '';
        if ($l =~ /^\s*class\s+([A-Za-z_]\w*)\s*(?:\(\s*([\w.]+))?/) {
            push @ids, { name => $1, line => $lineno, kind => 'class', lang => 'py', base => $2 }; next;
        }
        if ($l =~ /^([A-Za-z_]\w*)\s*(?::[^=]+)?=\s*[^=]/) {
            my $n = $1;
            push @ids, { name => $n, line => $lineno,
                         kind => (is_scream($n) ? 'const' : 'variable'), lang => 'py' };
        }
    }
    return @ids;
}

sub extract_rb {
    my ($file, $lines) = @_;
    my @ids; my $lineno = 0;
    for my $l (@$lines) {
        $lineno++;
        next if $l =~ /^\s*#/ || $l =~ /^\s*$/;
        next if $l =~ /ActiveRecord::Migration/;
        if ($l =~ /^\s*def\s+(?:self\.)?([A-Za-z_]\w*[?!]?)/) {
            push @ids, { name => $1, line => $lineno, kind => 'method', lang => 'rb' }; next;
        }
        if ($l =~ /^\s*(?:class|module)\s+([A-Z][\w:]*)(?:\s*<\s*([\w:]+))?/) {
            my ($n, $base) = ($1, $2); $n =~ s/.*:://;
            next if $n =~ /^Application[A-Z]/;
            push @ids, { name => $n, line => $lineno, kind => 'class', lang => 'rb', base => $base }; next;
        }
        if ($l =~ /^\s*([A-Z][A-Z0-9_]*)\s*=\s*[^=]/) {
            push @ids, { name => $1, line => $lineno, kind => 'const', lang => 'rb' }; next;
        }
        if ($l =~ /^\s*([a-z_]\w*)\s*=\s*[^=~]/) {
            push @ids, { name => $1, line => $lineno, kind => 'variable', lang => 'rb' };
        }
    }
    return @ids;
}

my %CASING_TEST = (kebab => \&is_kebab, camel => \&is_camel, pascal => \&is_pascal, snake => \&is_snake);

sub check_filename {
    my ($path) = @_;
    my $base = basename($path);
    return if $base =~ /^\./;
    return if $base =~ /\.module\./;
    return if $base =~ /\.d\.ts$/;
    return if $base =~ /^[\[+]/;
    my ($stem) = $base =~ /^([^.]+)/;
    return unless defined $stem && length $stem;
    return if $stem =~ /^_(?:app|document|error)$/;
    my ($ext) = $base =~ /\.([A-Za-z0-9]+)$/;
    for my $casing (keys %{ $FILE_CASING{lc($ext // '')} // {} }) {
        return if $CASING_TEST{$casing}->($stem);
    }

    if ($path =~ /\.(css|scss|sass|less)$/) {
        (my $s = $stem) =~ s/^_//;
        add('casing-files', 'CASING', 'error', $path, 0, $stem,
            "attendu en kebab-case") unless is_kebab($s);
    }
    elsif ($path =~ /\.go$/) {
        return if $stem =~ /^[0-9]{8,}_[a-z0-9_]+$/;
        add('casing-files', 'CASING', 'error', $path, 0, $stem,
            "attendu en snake_case (convention Go)") unless is_snake($stem);
    }
    elsif ($path =~ /\.(py|rb|dart)$/) {
        return if $stem =~ /^(__init__|__main__|conftest|Gemfile|Rakefile)$/;
        return if $path =~ /\.rb$/ && $stem =~ /^[0-9]{8,}_[a-z0-9_]+$/;
        add('casing-files', 'CASING', 'error', $path, 0, $stem,
            "attendu en snake_case") unless is_snake($stem);
    }
    elsif ($path =~ /\.(java|kt|cs)$/) {
        add('casing-files', 'CASING', 'error', $path, 0, $stem,
            "attendu en PascalCase") unless is_pascal($stem);
    }
    elsif ($path =~ /\.(ts|tsx|js|jsx|mjs|cjs|svelte)$/) {
        add('casing-files', 'CASING', 'error', $path, 0, $stem,
            "attendu en kebab-case (module) ou PascalCase (composant/classe) — une casse propre au projet se déclare dans custom.md")
            unless is_kebab($stem) || is_pascal($stem);
    }
}

my @FILES;
my $SKIP_DIR = qr/^(node_modules|\.git|dist|build|vendor|coverage|__pycache__|\.venv|venv|\.next|target|out|tmp)$/;
for my $t (@TARGETS) {
    if (-f $t) { push @FILES, $t }
    elsif (-d $t) {
        File::Find::find({ wanted => sub {
            if (-d $_) { $File::Find::prune = 1 if $_ =~ $SKIP_DIR; return }
            push @FILES, $File::Find::name
                if -f $_ && /\.(ts|tsx|js|jsx|mjs|cjs|svelte|go|py|rb|dart|java|kt|cs|css|scss|sass|less)$/;
        }, no_chdir => 0 }, $t);
    }
}
{ my %seen_file; @FILES = grep { !$seen_file{$_}++ } @FILES; }

for my $file (sort @FILES) {
    check_filename($file);
    next unless $file =~ /\.(ts|tsx|js|jsx|mjs|cjs|svelte|go|py|rb)$/;
    open my $fh, '<', $file or next;
    my @lines = <$fh>;
    close $fh;
    chomp @lines;
    my @ids = $file =~ /\.(py)$/      ? extract_py($file, \@lines)
            : $file =~ /\.(rb)$/      ? extract_rb($file, \@lines)
            : $file =~ /\.svelte$/    ? extract_svelte($file, \@lines)
            : $file =~ /\.go$/        ? extract_go($file, \@lines)
            :                           extract_ts($file, \@lines, ($file =~ /\.(tsx|jsx)$/ ? 1 : 0));
    my %seen;
    for my $id (@ids) {
        next if $seen{"$id->{name}\@$id->{line}"}++;
        check_identifier($file, $id);
    }
}

sub finding_key { my ($f) = @_; join "\0", $f->{rule}, $f->{name}, ($EXACT_BASELINE ? $f->{file} : basename($f->{file})) }
if ($BASELINE) {
    open my $bh, '<', $BASELINE or usage_error("baseline illisible : $BASELINE");
    my $raw = do { local $/; <$bh> };
    close $bh;
    my $base = eval { JSON::PP->new->decode($raw) } or usage_error("baseline invalide (JSON attendu de --json) : $BASELINE");
    my %known;
    $known{ finding_key($_) }++ for @{ $base->{findings} // [] };
    @F = grep { my $k = finding_key($_); $known{$k} ? ($known{$k}--, 0) : 1 } @F;
}

my %COUNT = map { $_ => { errors => 0, warnings => 0 } } @CHECKS;
$COUNT{ $_->{cat} }{ $_->{sev} eq 'error' ? 'errors' : 'warnings' }++ for @F;
my $ERRORS   = 0; $ERRORS   += $COUNT{$_}{errors}   for @CHECKS;
my $WARNINGS = 0; $WARNINGS += $COUNT{$_}{warnings} for @CHECKS;
my @SORTED = sort { $a->{file} cmp $b->{file} || $a->{line} <=> $b->{line} || $a->{rule} cmp $b->{rule} } @F;

if ($JSON) {
    my $out = {
        target   => (@TARGETS == 1 ? $TARGETS[0] : scalar(@TARGETS) . " cibles"),
        files    => scalar(@FILES),
        checks   => { map { $_ => { errors => $COUNT{$_}{errors} + 0, warnings => $COUNT{$_}{warnings} + 0 } } @CHECKS },
        errors   => $ERRORS + 0,
        warnings => $WARNINGS + 0,
        findings => [ map { { check => $_->{cat}, rule => $_->{rule}, severity => $_->{sev},
                              file => $_->{file}, line => $_->{line} + 0, name => $_->{name},
                              message => $_->{msg} } } @SORTED ],
    };
    print JSON::PP->new->canonical->encode($out), "\n";
    exit($ERRORS > 0 ? 1 : 0);
}

unless ($SUMMARY) {
    for my $f (@SORTED) {
        my $loc = $f->{line} ? "$f->{file}:$f->{line}" : $f->{file};
        my $tag = $f->{sev} eq 'error' ? c('0;31', "❌ " . sprintf('%-10s', $f->{rule}))
                                       : c('0;33', "⚠️  " . sprintf('%-10s', $f->{rule}));
        print "$tag $loc  '$f->{name}'\n";
        print "   → $f->{msg}\n";
    }
}
for my $ch (@CHECKS) {
    next if $ONLY && $ONLY ne $ch;
    print "RESULT:$ch:errors=$COUNT{$ch}{errors}:warnings=$COUNT{$ch}{warnings}\n";
}
print "\n";
print $ERRORS == 0 ? c('0;32', "✅  Aucune erreur — convention respectée.\n")
                   : c('0;31', "❌  $ERRORS erreur(s)\n");
print c('0;33', "⚠️  $WARNINGS warning(s) (n'échouent pas la CI)\n") if $WARNINGS;
exit($ERRORS > 0 ? 1 : 0);
